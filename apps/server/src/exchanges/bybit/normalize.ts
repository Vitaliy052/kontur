import {Decimal} from '../../market/decimal.ts';
import {z} from 'zod';
import {chartBarSchema,dailyPriceRange,decimalText,instrumentId,signedDecimalText,symbolSchema,timeSchema,tradeSchema} from '../../../../../packages/contracts/src/market.ts';
import type {Bar,FundingQuote,Instrument} from '../../../../../packages/contracts/src/market.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {OiPoint} from '../../../../../packages/contracts/src/wire.ts';
import type {MarketObservation} from '../adapter.ts';
import type {StreamKind} from '../stream-traffic.ts';

const positiveDecimal=decimalText.refine(value=>/[1-9]/.test(value));
const timeText=z.string().regex(/^\d+$/).transform(Number).pipe(timeSchema);
const funding=z.object({symbol:symbolSchema,fundingRate:signedDecimalText.transform(Number),nextFundingTime:timeText});
export function bybitFunding(rows:unknown[]):Map<string,FundingQuote> {
  return new Map(rows.flatMap(raw=>{
    const row=funding.safeParse(raw);
    return row.success&&row.data.nextFundingTime>0?[[row.data.symbol,{rate:row.data.fundingRate,nextAt:row.data.nextFundingTime}]]:[];
  }));
}
const ExactDecimal=Decimal.clone({precision:112});
const instrument=z.object({
  symbol:symbolSchema,baseCoin:z.string().min(1),quoteCoin:z.literal('USDT'),settleCoin:z.literal('USDT'),
  status:z.literal('Trading'),contractType:z.literal('LinearPerpetual'),isPreListing:z.literal(false).optional(),
  underlyingTicker:z.literal('').optional(),marketRegion:z.literal('').optional(),symbolType:z.enum(['','innovation']).optional(),
  priceFilter:z.object({tickSize:positiveDecimal}),lotSizeFilter:z.object({qtyStep:positiveDecimal}),
});
const tickerStats=z.object({symbol:symbolSchema,lastPrice:positiveDecimal,turnover24h:decimalText,
  highPrice24h:decimalText.optional().catch(undefined),lowPrice24h:decimalText.optional().catch(undefined),
  price24hPcnt:signedDecimalText.transform(value=>new Decimal(value).times(100).toNumber()).optional().catch(undefined)});

export function bybitCatalog(rows:unknown[],tickers:unknown[],updatedAt:number):Instrument[] {
  const stats=new Map<string,z.infer<typeof tickerStats>>();
  for(const raw of tickers) {
    const ticker=tickerStats.safeParse(raw);
    if(ticker.success) stats.set(ticker.data.symbol,ticker.data);
  }
  const result=new Map<string,Instrument>();
  for(const raw of rows) {
    const parsed=instrument.safeParse(raw);
    if(!parsed.success) continue;
    const row=parsed.data;
    const ticker=stats.get(row.symbol);
    result.set(row.symbol,{
      id:instrumentId('bybit',row.symbol),exchange:'bybit',symbol:row.symbol,base:row.baseCoin,
      tickSize:row.priceFilter.tickSize,qtyStep:row.lotSizeFilter.qtyStep,
      price:ticker?.lastPrice??null,turnover24h:ticker?.turnover24h??null,priceChange24h:ticker?.price24hPcnt??null,
      volatility24h:dailyPriceRange(ticker?.highPrice24h,ticker?.lowPrice24h),updatedAt,
    });
  }
  return [...result.values()];
}

const kline=z.tuple([timeText,positiveDecimal,positiveDecimal,positiveDecimal,positiveDecimal,decimalText,decimalText]);
export function bybitBars(rows:unknown[],before:number,frame:ChartFrame='3m',observedAt=before):Bar[] {
  const duration=frameMs(frame);
  const cutoff=frameBucket(before,frame);
  const schema=chartBarSchema(frame);
  const bars=new Map<number,Bar>();
  for(const raw of rows) {
    const parsed=kline.safeParse(raw);
    if(!parsed.success) continue;
    const [openAt,open,high,low,close,,turnover]=parsed.data;
    if(openAt>=cutoff) continue;
    const bar=schema.safeParse({openAt,open,high,low,close,turnover,quality:'complete',final:openAt+duration<=observedAt,revision:0});
    if(bar.success) bars.set(openAt,bar.data);
  }
  return [...bars.values()].sort((a,b)=>a.openAt-b.openAt);
}

const historyOi=z.object({timestamp:timeText,openInterest:decimalText});
export function bybitOiHistory(rows:unknown[],before:number):OiPoint[] {
  return rows.flatMap(raw=>{
    const row=historyOi.safeParse(raw);
    if(!row.success||row.data.timestamp>=before) return [];
    return [{time:row.data.timestamp,base:row.data.openInterest,mark:null,markAt:null}];
  });
}

const message=z.object({op:z.string().optional(),req_id:z.string().optional(),success:z.boolean().optional(),
  topic:z.string().optional(),type:z.string().optional(),ts:timeSchema.optional(),data:z.unknown().optional()});
const fill=z.object({T:timeSchema,s:symbolSchema,v:positiveDecimal,p:positiveDecimal});
const publicTrade=fill.extend({i:z.string().min(1).max(80)});
const liquidation=fill.extend({S:z.enum(['Buy','Sell'])});
const tickerUpdate=z.object({symbol:symbolSchema,markPrice:z.unknown().optional(),openInterest:z.unknown().optional()});
type TickerState={eventAt:number;mark:string|null;markAt:number|null};
type MessageKind='ack'|'error'|'market'|'other'|'invalid';

export function bybitMessages(allowed:Set<string>,waiting:Set<string>,emit:(event:MarketObservation)=>void) {
  const tickerState=new Map<string,TickerState>();
  return (raw:string,receivedAt:number,classify?:(kind:StreamKind)=>void):MessageKind=>{
    const parsed=message.safeParse(JSON.parse(raw));
    if(!parsed.success) return 'invalid';
    const frame=parsed.data;
    if(frame.op==='subscribe') {
      if(frame.success===false) return 'error';
      if(frame.success===true&&frame.req_id&&waiting.delete(frame.req_id)) return 'ack';
      return 'other';
    }
    if(!frame.topic) return 'other';
    const [topic,symbol,...tail]=frame.topic.split('.');
    classify?.(topic==='publicTrade'?'trades':topic==='tickers'?'quotes':topic==='allLiquidation'?'liquidations':'other');
    if(!allowed.has(symbol)||tail.length) return 'other';
    const id=instrumentId('bybit',symbol);
    if(topic==='tickers') {
      const eventAt=frame.ts;
      const update=tickerUpdate.safeParse(frame.data);
      if(eventAt===undefined||!update.success||update.data.symbol!==symbol) return 'invalid';
      const previous=tickerState.get(symbol);
      if(previous&&eventAt<previous.eventAt) return 'other';
      if(frame.type!=='snapshot'&&(frame.type!=='delta'||!previous)) return 'other';
      const state:TickerState=frame.type==='snapshot'||!previous ? {eventAt,mark:null,markAt:null} : {...previous,eventAt};
      const mark=positiveDecimal.safeParse(update.data.markPrice);
      if(mark.success) {
        state.mark=mark.data;
        state.markAt=eventAt;
        emit({kind:'mark',instrumentId:id,eventAt,receivedAt,price:mark.data});
      }
      tickerState.set(symbol,state);
      const oi=decimalText.safeParse(update.data.openInterest);
      if(oi.success) emit({kind:'oi',instrumentId:id,eventAt,receivedAt,point:{time:eventAt,base:oi.data,
        mark:state.mark,markAt:state.markAt}});
      return 'market';
    }
    if(topic!=='publicTrade'&&topic!=='allLiquidation') return 'other';
    if(!Array.isArray(frame.data)||frame.type!=='snapshot') return 'invalid';
    let recognized=false;
    if(topic==='publicTrade') {
      for(const rawTrade of frame.data) {
        const entry=publicTrade.safeParse(rawTrade);
        if(!entry.success||entry.data.s!==symbol) continue;
        const t=entry.data;
        const trade=tradeSchema.safeParse({kind:'trade',instrumentId:id,eventAt:t.T,receivedAt,tradeId:t.i,
          source:'publicTrade',quality:'complete',price:t.p,qtyBase:t.v,quoteTurnover:new ExactDecimal(t.p).times(t.v).toFixed()});
        if(!trade.success) continue;
        emit(trade.data);
        recognized=true;
      }
    } else if(topic==='allLiquidation') {
      for(const rawFill of frame.data) {
        const entry=liquidation.safeParse(rawFill);
        if(!entry.success||entry.data.s!==symbol) continue;
        const l=entry.data;
        const quote=new ExactDecimal(l.p).times(l.v).toFixed();
        emit({kind:'liquidation',instrumentId:id,eventAt:l.T,receivedAt,priceBasis:'bankruptcy',referencePrice:l.p,qtyBase:l.v,
          point:{time:l.T,long:l.S==='Buy'?quote:'0',short:l.S==='Sell'?quote:'0'}});
        recognized=true;
      }
    }
    return recognized?'market':frame.data.length?'invalid':'other';
  };
}

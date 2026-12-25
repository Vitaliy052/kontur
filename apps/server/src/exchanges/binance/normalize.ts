import {Decimal} from '../../market/decimal.ts';
import {parse,isLosslessNumber} from 'lossless-json';
import {z} from 'zod';
import {chartBarSchema,dailyPriceRange,decimalText,instrumentId,signedDecimalText,symbolSchema,tradeSchema} from '../../../../../packages/contracts/src/market.ts';
import type {Bar,Instrument,Trade} from '../../../../../packages/contracts/src/market.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';

const catalogRow=z.object({symbol:symbolSchema,baseAsset:z.string(),marginAsset:z.literal('USDT'),quoteAsset:z.literal('USDT'),
  contractType:z.literal('PERPETUAL'),status:z.literal('TRADING'),underlyingType:z.literal('COIN'),
  filters:z.array(z.object({filterType:z.string(),tickSize:decimalText.optional(),stepSize:decimalText.optional()}))});
const ticker=z.object({symbol:symbolSchema,lastPrice:decimalText,quoteVolume:decimalText,
  highPrice:decimalText.optional().catch(undefined),lowPrice:decimalText.optional().catch(undefined),count:z.number().int().nonnegative().optional().catch(undefined),
  priceChangePercent:signedDecimalText.transform(Number).optional().catch(undefined)});
export function binanceCatalog(rows:unknown[],tickers:unknown[],updatedAt:number):Instrument[] {
  const stats=new Map<string,z.infer<typeof ticker>>();
  for(const raw of tickers) {
    const t=ticker.safeParse(raw);
    if(t.success) stats.set(t.data.symbol,t.data);
  }
  return rows.flatMap(raw=>{
    const result=catalogRow.safeParse(raw);
    if(!result.success) return [];
    const row=result.data;
    const tickSize=row.filters.find(x=>x.filterType==='PRICE_FILTER')?.tickSize;
    const qtyStep=row.filters.find(x=>x.filterType==='LOT_SIZE')?.stepSize;
    if(!tickSize||!qtyStep) return [];
    const t=stats.get(row.symbol);
    return [{id:instrumentId('binance',row.symbol),exchange:'binance',symbol:row.symbol,base:row.baseAsset,tickSize,qtyStep,
      price:t?.lastPrice??null,turnover24h:t?.quoteVolume??null,priceChange24h:t?.priceChangePercent??null,
      trades24h:t?.count??null,volatility24h:dailyPriceRange(t?.highPrice,t?.lowPrice),updatedAt}];
  });
}
const rawTrade=z.object({m:z.boolean().optional(),e:z.literal('aggTrade'),s:symbolSchema,p:decimalText,q:decimalText,
  a:z.string().regex(/^\d+$/),T:z.number().int().nonnegative(),st:z.literal(1).optional()});
export function binanceTrade(raw:string,receivedAt:number):Trade|null {
  let data:unknown;
  try {
    const frame=parse(raw,(key,value)=>isLosslessNumber(value) ? (key==='a'?value.value:Number(value.value)) : value) as {data?:unknown};
    data=frame?.data??frame;
  } catch {return null;}
  const result=rawTrade.safeParse(data);
  if(!result.success) return null;
  const t=result.data;
  const price=new Decimal(t.p);
  const qty=new Decimal(t.q);
  if(price.lte(0)||qty.lte(0)) return null;
  return tradeSchema.parse({kind:'trade',instrumentId:instrumentId('binance',t.s),eventAt:t.T,receivedAt,
    tradeId:t.a,buyerMaker:t.m,source:'aggTrade',quality:'complete',price:t.p,qtyBase:t.q,quoteTurnover:price.times(qty).toFixed()});
}
export function binanceBars(rows:unknown[],before:number,frame:ChartFrame='3m',observedAt=before):Bar[] {
  const duration=frameMs(frame);
  const cutoff=frameBucket(before,frame);
  const schema=chartBarSchema(frame);
  return rows.flatMap(row=>{
    if(!Array.isArray(row)||typeof row[0]!=='number'||row[0]>=cutoff||row[6]!==row[0]+duration-1) return [];
    const bar=schema.safeParse({openAt:row[0],open:row[1],high:row[2],low:row[3],close:row[4],turnover:row[7],
      quality:'complete',final:row[0]+duration<=observedAt,revision:0});
    return bar.success?[bar.data]:[];
  }).sort((a,b)=>a.openAt-b.openAt);
}

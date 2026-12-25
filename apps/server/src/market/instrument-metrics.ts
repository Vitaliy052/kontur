import {instrumentId} from '../../../../packages/contracts/src/market.ts';
import type {Bar,Exchange,FundingQuote,InstrumentMetrics} from '../../../../packages/contracts/src/market.ts';
import {frameBucket,frameMs} from '../../../../packages/contracts/src/time.ts';
import type {Store} from '../storage/store.ts';
import type {NativeChartSource} from './chart-history.ts';
import {SharedRead} from './shared-read.ts';

type RangeBar=Pick<Bar,'openAt'|'high'|'low'|'close'|'final'>;
export const natrDepth=96;
// Only use a complete, aligned window. The live minute must never enter Wilder smoothing.
export function natrFromMinutes(minutes:readonly Bar[],before:number){
  const first=before-natrDepth*300_000;
  if(minutes.length<natrDepth*5)return null;
  const offset=minutes.findIndex(b=>b.openAt===first);
  if(offset<0||offset+natrDepth*5>minutes.length)return null;
  const bars:RangeBar[]=[];
  for(let i=0;i<natrDepth*5;i++){
    const b=minutes[offset+i];
    if(b.openAt!==first+i*60_000||!b.final||b.quality!=='complete')return null;
    if(i%5===0)bars.push({openAt:b.openAt,high:b.high,low:b.low,close:b.close,final:true});
    else{
      const current=bars.at(-1)!;
      if(+b.high>+current.high)current.high=b.high;
      if(+b.low<+current.low)current.low=b.low;
      current.close=b.close;
    }
  }
  return natr5m(bars,before);
}
export function natr5m(bars:RangeBar[],before:number):number|null {
  const period=14;
  const step=frameMs('5m');
  const closed=bars.filter(bar=>bar.final&&bar.openAt<before);
  const last=closed.at(-1);
  if(!last||last.openAt!==before-step||+last.close<=0) return null;
  let count=0,atr=0;
  for(let i=1;i<closed.length;i++) {
    const previous=closed[i-1],bar=closed[i];
    if(bar.openAt-previous.openAt!==step) {count=0;atr=0;continue;}
    const range=Math.max(+bar.high-+bar.low,Math.abs(+bar.high-+previous.close),Math.abs(+bar.low-+previous.close));
    count++;
    if(count<=period) atr+=range/period;
    else atr=(atr*(period-1)+range)/period;
  }
  return count>=period?100*atr/+last.close:null;
}

const correlationPeriods=288;
export function btcCorrelation(instrument:Bar[],bitcoin:Bar[],before:number):number|null {
  const step=frameMs('5m');
  const closes=(bars:Bar[])=>new Map(bars.filter(bar=>bar.final&&+bar.close>0).map(bar=>[bar.openAt,+bar.close]));
  const prices=closes(instrument),reference=closes(bitcoin);
  const pairs:[number,number][]=[];
  let sumX=0,sumY=0;
  for(let t=before-correlationPeriods*step;t<before;t+=step) {
    const x=prices.get(t),previousX=prices.get(t-step),y=reference.get(t),previousY=reference.get(t-step);
    if(x===undefined||y===undefined||previousX===undefined||previousY===undefined) continue;
    const dx=Math.log(x/previousX),dy=Math.log(y/previousY);
    pairs.push([dx,dy]);
    sumX+=dx;
    sumY+=dy;
  }
  if(pairs.length<Math.ceil(correlationPeriods*.8)) return null;
  const meanX=sumX/pairs.length,meanY=sumY/pairs.length;
  let varianceX=0,varianceY=0,covariance=0;
  for(const [x,y] of pairs) {
    const dx=x-meanX,dy=y-meanY;
    varianceX+=dx*dx;
    varianceY+=dy*dy;
    covariance+=dx*dy;
  }
  return varianceX>0&&varianceY>0?Math.max(-1,Math.min(1,covariance/Math.sqrt(varianceX*varianceY))):null;
}

export function createInstrumentMetrics(store:Store,native?:NativeChartSource,
  loadFunding?:(exchange:Exchange,signal:AbortSignal)=>Promise<Map<string,FundingQuote>>,
  sharedNatr?:(id:string,before:number,value:number|null)=>number|null) {
  const candles=new Map<string,{before:number;value:SharedRead<Bar[]>}>();
  const funding=new Map<Exchange,{expires:number;value:SharedRead<Map<string,FundingQuote>>}>();

  function bars(id:string,before:number,signal?:AbortSignal) {
    if(!native) return Promise.resolve([]);
    const existing=candles.get(id);
    if(existing?.before===before&&!existing.value.cancelled) return existing.value.read(signal);
    const value=new SharedRead<Bar[]>(stop=>native(id,before,correlationPeriods+1,'5m',stop,{background:true}).catch(()=>{
      if(candles.get(id)?.value===value) candles.delete(id);
      return [];
    }));
    candles.set(id,{before,value});
    if(candles.size>128) candles.delete(candles.keys().next().value!);
    return value.read(signal);
  }

  async function nextFunding(exchange:Exchange,symbol:string,signal?:AbortSignal):Promise<FundingQuote|null> {
    if(!loadFunding) return null;
    let entry=funding.get(exchange);
    if(!entry||entry.value.cancelled||entry.expires<=Date.now()) {
      const next={expires:Infinity,value:new SharedRead(stop=>loadFunding(exchange,stop).then(quotes=>{
        const now=Date.now();
        next.expires=now+45_000;
        for(const quote of quotes.values()) if(quote.nextAt>now) next.expires=Math.min(next.expires,quote.nextAt);
        return quotes;
      }).catch(()=>{
        next.expires=Date.now()+5000;
        return new Map<string,FundingQuote>();
      }))};
      funding.set(exchange,next);
      entry=next;
    }
    const quote=(await entry.value.read(signal)).get(symbol);
    return quote&&quote.nextAt>Date.now()?quote:null;
  }

  return async (id:string,signal?:AbortSignal):Promise<InstrumentMetrics>=>{
    const instrument=await store.chartInstrument(id);
    const result:InstrumentMetrics={
      turnover24h:instrument?.turnover24h??null,priceChange24h:instrument?.priceChange24h??null,
      natr5m:null,correlationBtc:null,funding:null,
    };
    if(signal?.aborted||instrument?.status!=='trading') return result;
    const before=frameBucket(Date.now(),'5m');
    const exchange=id.startsWith('binance:')?'binance':'bybit';
    const symbol=id.split(':')[2];
    const [history,bitcoin,quote]=await Promise.all([
      bars(id,before,signal),bars(instrumentId(exchange,'BTCUSDT'),before,signal),nextFunding(exchange,symbol,signal),
    ]);
    const measured=natr5m(history.filter(b=>b.final&&b.openAt<before).slice(-natrDepth),before);
    return {...result,natr5m:sharedNatr?.(id,before,measured)??measured,correlationBtc:btcCorrelation(history,bitcoin,before),funding:quote};
  };
}

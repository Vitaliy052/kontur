import {instrumentId} from '../../../../packages/contracts/src/market.ts';
import type {Bar,Exchange,FundingQuote,InstrumentMetrics} from '../../../../packages/contracts/src/market.ts';
import {frameBucket,frameMs} from '../../../../packages/contracts/src/time.ts';
import type {Store} from '../storage/store.ts';
import type {NativeChartSource} from './chart-history.ts';

export function natr5m(bars:Bar[],before:number):number|null {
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
  loadFunding?:(exchange:Exchange)=>Promise<Map<string,FundingQuote>>) {
  const candles=new Map<string,{before:number;value:Promise<Bar[]>}>();
  const funding=new Map<Exchange,{expires:number;value:Promise<Map<string,FundingQuote>>}>();

  function bars(id:string,before:number) {
    if(!native) return Promise.resolve([]);
    const existing=candles.get(id);
    if(existing?.before===before) return existing.value;
    const value=native(id,before,correlationPeriods+1,'5m',undefined,{background:true}).catch(()=>{
      if(candles.get(id)?.value===value) candles.delete(id);
      return [];
    });
    candles.set(id,{before,value});
    if(candles.size>128) candles.delete(candles.keys().next().value!);
    return value;
  }

  async function nextFunding(exchange:Exchange,symbol:string):Promise<FundingQuote|null> {
    if(!loadFunding) return null;
    let entry=funding.get(exchange);
    if(!entry||entry.expires<=Date.now()) {
      const next={expires:Infinity,value:loadFunding(exchange).then(quotes=>{
        const now=Date.now();
        next.expires=now+45_000;
        for(const quote of quotes.values()) if(quote.nextAt>now) next.expires=Math.min(next.expires,quote.nextAt);
        return quotes;
      }).catch(()=>{
        next.expires=Date.now()+5000;
        return new Map<string,FundingQuote>();
      })};
      funding.set(exchange,next);
      entry=next;
    }
    const quote=(await entry.value).get(symbol);
    return quote&&quote.nextAt>Date.now()?quote:null;
  }

  return async (id:string):Promise<InstrumentMetrics>=>{
    const instrument=await store.chartInstrument(id);
    const result:InstrumentMetrics={
      turnover24h:instrument?.turnover24h??null,priceChange24h:instrument?.priceChange24h??null,
      natr5m:null,correlationBtc:null,funding:null,
    };
    if(instrument?.status!=='trading') return result;
    const before=frameBucket(Date.now(),'5m');
    const exchange=id.startsWith('binance:')?'binance':'bybit';
    const symbol=id.split(':')[2];
    const [history,bitcoin,quote]=await Promise.all([
      bars(id,before),bars(instrumentId(exchange,'BTCUSDT'),before),nextFunding(exchange,symbol),
    ]);
    return {...result,natr5m:natr5m(history.slice(-100),before),correlationBtc:btcCorrelation(history,bitcoin,before),funding:quote};
  };
}

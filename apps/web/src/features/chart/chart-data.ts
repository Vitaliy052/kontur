import type {PriceFormatBuiltIn,UTCTimestamp} from 'lightweight-charts';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Chart,ChartOiPoint,LiqPoint,Signal} from '../../../../../packages/contracts/src/wire.ts';
import {frameBucket,frameMs} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {api} from '../../api.ts';

export function watchlistArchiveDays(frame:ChartFrame,depth?:number) {
  if(depth===undefined)return;
  const days=Math.ceil(depth*frameMs(frame)/86_400_000)+1;
  return days>30?days:undefined;
}

export function fetchChartArchive(id:string,before?:number,signal?:AbortSignal,frame:ChartFrame='3m',at?:number,limit=500,panels=true,days?:number) {
  const params=new URLSearchParams({instrumentId:id,archive:'1',limit:String(limit),frame});
  if(before!==undefined) params.set('before',String(before));
  if(at!==undefined) params.set('at',String(at));
  if(!panels) params.set('panels','0');
  if(days!==undefined) params.set('days',String(days));
  return api<Chart>('chart?'+params,{signal});
}

export function signalBars(history:Bar[],snapshot:Bar[],at:number,frame:ChartFrame) {
  const closedAtSignal=(bar:Bar)=>bar.final&&bar.openAt+frameMs(frame)<=at;
  const closed=history.filter(closedAtSignal);
  // Stored signal snapshots do not timestamp each trade in the open candle.
  return frame==='3m'?mergeChartBars(closed,snapshot.filter(closedAtSignal)):closed;
}

export function mergeChartBars(older:Bar[]=[],current:Bar[]=[]) {
  const merged=new Map(older.map(bar=>[bar.openAt,bar]));
  for(const bar of current) {
    const authoritative=merged.get(bar.openAt);
    if(bar.quality!=='partial'||!authoritative?.final||authoritative.quality==='partial') merged.set(bar.openAt,bar);
  }
  return [...merged.values()].sort((a,b)=>a.openAt-b.openAt);
}

export function projectLiveBars(bars:Bar[],quote:Bar|undefined,frame:ChartFrame,previous?:Bar,asOf=0):Bar[] {
  if(frame==='3m'||quote?.lastTradeAt===undefined) return bars;
  if(quote.lastTradeAt<asOf) return bars;
  const openAt=frameBucket(quote.lastTradeAt,frame);
  const last=bars.at(-1);
  if(last&&(last.openAt>openAt||(last.openAt===openAt&&last.final))) return bars;
  const close=quote.close;
  const prior=previous?.openAt===openAt?previous:undefined;
  if(last?.openAt===openAt) {
    const high=maxPrice(maxPrice(last.high,prior?.high??close),close);
    const low=minPrice(minPrice(last.low,prior?.low??close),close);
    if(last.close===close&&last.high===high&&last.low===low) return bars;
    return [...bars.slice(0,-1),{...last,close,high,low}];
  }
  return [...bars,{openAt,open:prior?.open??close,high:maxPrice(prior?.high??close,close),low:minPrice(prior?.low??close,close),
    close,turnover:'0',final:false,quality:'partial',revision:0}];
}
const maxPrice=(a:string,b:string)=>+a>=+b?a:b;
const minPrice=(a:string,b:string)=>+a<=+b?a:b;

const decimals=(value:string)=>value.split('.')[1]?.replace(/0+$/,'').length??0;

export function chartPriceFormat(bars:Bar[],tickSize?:string):PriceFormatBuiltIn {
  const step=tickSize&&Number(tickSize)>0?Number(tickSize):undefined;
  const tickDecimals=step?decimals(tickSize!):0;
  let precision=step?tickDecimals:bars.length?0:2;
  for(const bar of bars) {
    precision=Math.max(precision,decimals(bar.open),decimals(bar.high),decimals(bar.low),decimals(bar.close));
  }
  return {type:'price',precision,minMove:step&&precision===tickDecimals?step:Number('1e-'+precision)};
}

const seconds=(ms:number)=>Math.floor(ms/1000) as UTCTimestamp;
export function mergeChartOi(older:ChartOiPoint[]=[],current:ChartOiPoint[]=[]) {
  const merged=new Map(older.map(point=>[point.time,point]));
  for(const point of current) {
    const span=point.span??merged.get(point.time)?.span;
    merged.set(point.time,span===point.span?point:{...point,span});
  }
  return [...merged.values()].sort((a,b)=>a.time-b.time);
}

export function chartSignalMarkers(bars:Bar[],signals:Pick<Signal,'id'|'marketAt'>[],frame:ChartFrame) {
  const active=new Set(bars.map(bar=>bar.openAt));
  const markers=new Map<string|number,{id:string;time:UTCTimestamp}>();
  for(const signal of signals) {
    const openAt=frameBucket(signal.marketAt,frame);
    if(!active.has(openAt)) continue;
    const key=frame==='1m'?signal.id:openAt;
    markers.set(key,{time:seconds(openAt),id:String(key)});
  }
  return [...markers.values()].sort((a,b)=>a.time-b.time);
}

export function chartPanels(bars:Bar[],oi:ChartOiPoint[],liq:LiqPoint[],frame:ChartFrame='3m') {
  const lastOi=new Map<number,ChartOiPoint>();
  for(const point of oi) {
    const at=frameBucket(point.time,frame);
    if((lastOi.get(at)?.time??-1)<=point.time) lastOi.set(at,point);
  }
  const amounts=new Map<number,{long:number;short:number}>();
  for(const point of liq) {
    const at=frameBucket(point.time,frame);
    const previous=amounts.get(at);
    amounts.set(at,{long:(previous?.long??0)+Number(point.long),short:(previous?.short??0)+Number(point.short)});
  }
  return {
    oi:bars.map(({openAt})=>{
      const point=lastOi.get(openAt);
      const time=seconds(openAt);
      return point?{time,value:Number(point.base)}:{time};
    }),
    long:bars.map(({openAt})=>{
      const point=amounts.get(openAt);
      const time=seconds(openAt);
      return point?{time,value:point.long}:{time};
    }),
    short:bars.map(({openAt})=>{
      const point=amounts.get(openAt);
      const time=seconds(openAt);
      return point?{time,value:-point.short}:{time};
    }),
  };
}

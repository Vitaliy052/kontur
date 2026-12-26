import type {PriceFormatBuiltIn,UTCTimestamp} from 'lightweight-charts';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Chart,ChartMode,ChartOiPoint,LiqPoint,Signal} from '../../../../../packages/contracts/src/wire.ts';
import {frameBucket,frameMs} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {api} from '../../api.ts';
import {withTimeout} from '../../request-signal.ts';
import {preferChartBar} from '../../../../../packages/contracts/src/chart-bars.ts';

export function chartArchiveDays(frame:ChartFrame,depth:number) {
  const days=Math.ceil(depth*frameMs(frame)/86_400_000)+1;
  return days>30?days:undefined;
}

export function fetchChartArchive(id:string,before?:number,signal?:AbortSignal,frame:ChartFrame='3m',at?:number,limit=500,panels=true,days?:number,mode:ChartMode='sync') {
  const params=new URLSearchParams({instrumentId:id,archive:'1',limit:String(limit),frame,mode});
  if(before!==undefined) params.set('before',String(before));
  if(at!==undefined) params.set('at',String(at));
  if(!panels) params.set('panels','0');
  if(days!==undefined) params.set('days',String(days));
  const deadline=signal?withTimeout(signal,30000):AbortSignal.timeout(30000);
  return api<Chart>('chart?'+params,{signal:deadline}).then(chart=>{
    deadline.throwIfAborted();
    if(chart.instrumentId!==id)throw Error('Получена история другого инструмента');
    return chart;
  });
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
    merged.set(bar.openAt,preferChartBar(merged.get(bar.openAt),bar));
  }
  return [...merged.values()].sort((a,b)=>a.openAt-b.openAt);
}

// A loaded page defines the chart's history window. A stream snapshot may
// contain unrelated old bars from before this instrument left the scanner.
// Earlier pages are requested explicitly, not reintroduced by that snapshot.
export function mergeChartSnapshot(history:Chart|undefined,snapshot:Bar[],frame:ChartFrame,now=Date.now()) {
  if(!history||history.history?.unavailable) return mergeChartBars(history?.bars,snapshot);
  const from=history.bars[0]?.openAt??frameBucket(history.history?.asOf??now,frame);
  return mergeChartBars(history.bars,snapshot.filter(bar=>bar.openAt>=from));
}

export function needsChartHistory(bars:Bar[],frame:ChartFrame,depth:number,now=Date.now()) {
  const recent=bars.slice(-depth),step=frameMs(frame);
  if(recent.length<depth||(recent.at(-1)?.openAt??-Infinity)<frameBucket(now,frame)-step) return true;
  // The user can zoom beyond the initial depth. Repair gaps anywhere in the
  // supplied snapshot so older disconnected segments cannot become visible.
  return bars.some((bar,i)=>i>0&&bar.openAt-bars[i-1].openAt!==step||bar.final&&bar.quality==='partial');
}

// Whitespace is a timestamp only, never an invented OHLC/volume observation.
// Bound huge offline gaps; endpoints still disclose the missing time range.
export function chartTimeSlots(bars:Bar[],frame:ChartFrame,maxEmptySlots=1000) {
  const slots:number[]=[],step=frameMs(frame);
  let budget=Math.max(2,Math.min(1000,maxEmptySlots));
  for(const bar of bars) {
    const previous=slots.at(-1);
    if(previous!==undefined&&bar.openAt>previous+step) {
      const missing=Math.round((bar.openAt-previous)/step)-1;
      if(missing<=budget) {
        for(let at=previous+step;at<bar.openAt;at+=step) slots.push(at);
        budget-=missing;
      } else {
        slots.push(previous+step);
        if(bar.openAt-step!==previous+step) slots.push(bar.openAt-step);
      }
    }
    slots.push(bar.openAt);
  }
  return slots;
}

export type LiveQuote={at:number;price:string};

export function mergeFallbackBars(bars:Bar[],fallback:Map<number,{bar:Bar;asOf:number}>|undefined,nativeAsOf=0) {
  if(!fallback?.size) return bars;
  const merged=new Map(bars.map(bar=>[bar.openAt,bar]));
  let changed=false;
  for(const {bar,asOf} of fallback.values()) {
    const previous=merged.get(bar.openAt);
    if(previous&&(asOf<=nativeAsOf||(previous.lastTradeAt??0)>asOf||previous.final&&!bar.final||
      previous.final&&previous.quality!=='partial'&&bar.quality==='partial')) continue;
    // REST has its own revision counter (usually zero); its observation time
    // orders it against the stream, after protecting complete closed candles.
    merged.set(bar.openAt,bar);
    changed=true;
  }
  return changed?[...merged.values()].sort((a,b)=>a.openAt-b.openAt):bars;
}

export function projectLiveBars(bars:Bar[],quote:LiveQuote|undefined,frame:ChartFrame,previous?:Bar,asOf=0):Bar[] {
  if(!quote||!bars.length) return bars;
  const openAt=frameBucket(quote.at,frame);
  const last=bars.at(-1);
  if(last&&(last.openAt>openAt||(last.openAt===openAt&&last.final))) return bars;
  // Native REST candles often omit exact trade times. Their observation
  // watermark still prevents an older shared quote from rolling price back.
  if(quote.at<=(last?.lastTradeAt??asOf)) return bars;
  const close=quote.price;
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

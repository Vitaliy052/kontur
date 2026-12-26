import {frameBucket,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {fetchChartArchive} from './chart-data.ts';

// Default for callers without an explicit depth.
export const recentChartDepth=180;
type Entry={chart:Chart;loadedAt:number;size:number};
const cache=new Map<string,Entry>();
let bytes=0;
type Pending={work:Promise<Chart>;controller:AbortController;readers:number};
const pending=new Map<string,Pending>();

function subscribe(entry:Pending,signal?:AbortSignal) {
  entry.readers++;
  if(!signal)return entry.work;
  return new Promise<Chart>((resolve,reject)=>{
    const cancel=()=>{
      if(--entry.readers===0)entry.controller.abort();
      reject(signal.reason);
    };
    signal.addEventListener('abort',cancel,{once:true});
    entry.work.then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel));
  });
}

const keyFor=(id:string,frame:ChartFrame,at:number|undefined,panels:boolean,depth:number,days?:number)=>
  [id,frame,at??'live',panels,depth,days??30].join('|');

export function clearRecentCharts(){
  for(const entry of pending.values())entry.controller.abort();
  pending.clear();
  cache.clear();
  bytes=0;
}

export function readRecentChart(id:string,frame:ChartFrame,at?:number,panels=true,maxAge=300_000,depth=recentChartDepth,days?:number) {
  const full=cache.get(keyFor(id,frame,at,true,depth,days));
  const price=panels?undefined:cache.get(keyFor(id,frame,at,false,depth,days));
  const entry=price&&(!full||price.loadedAt>full.loadedAt)?price:full;
  const now=Date.now();
  if(!entry||now<entry.loadedAt||now-entry.loadedAt>maxAge)return;
  if(at===undefined&&maxAge<=2000&&frameBucket(now,frame)!==frameBucket(entry.loadedAt,frame))return;
  return entry.chart;
}

export function rememberChart(id:string,frame:ChartFrame,at:number|undefined,panels:boolean,depth:number,
  days:number|undefined,chart:Chart,loadedAt:number){
  if(!chart.bars.length||chart.history?.unavailable||chart.instrumentId&&chart.instrumentId!==id)return;
  const key=keyFor(id,frame,at,panels,depth,days);
  const old=cache.get(key);
  if(old&&old.loadedAt>loadedAt)return;
  const size=JSON.stringify(chart).length*2;
  if(size>24*1024*1024)return;
  bytes+=size-(old?.size??0);
  cache.delete(key);
  cache.set(key,{chart,loadedAt,size});
  for(const [k,v] of cache){
    if(cache.size<=64&&bytes<=24*1024*1024)break;
    cache.delete(k);bytes-=v.size;
  }
}

export function fetchRecentChart(id:string,frame:ChartFrame,at?:number,panels=true,signal?:AbortSignal,depth=recentChartDepth,days?:number) {
  signal?.throwIfAborted();
  const key=keyFor(id,frame,at,panels,depth,days);
  const existing=pending.get(key)??pending.get(keyFor(id,frame,at,true,depth,days));
  if(existing&&!existing.controller.signal.aborted)return subscribe(existing,signal);
  const fresh=readRecentChart(id,frame,at,panels,at===undefined?2_000:8_000,depth,days);
  if(fresh)return Promise.resolve(fresh);
  const controller=new AbortController(),started=Date.now();
  const work=fetchChartArchive(id,undefined,controller.signal,frame,at,depth,panels,days).then(chart=>{
    controller.signal.throwIfAborted();
    if(chart.instrumentId&&chart.instrumentId!==id)throw Error('Получена история другого инструмента');
    // Slow requests can finish with a freshly generated snapshot. Only trust
    // server timestamps inside this request's actual lifetime.
    const asOf=chart.history?.asOf;
    const loadedAt=asOf!==undefined&&asOf>=started&&asOf<=Date.now()?asOf:started;
    rememberChart(id,frame,at,panels,depth,days,chart,loadedAt);
    return chart;
  }).finally(()=>{if(pending.get(key)?.controller===controller)pending.delete(key);});
  const entry={work,controller,readers:0};
  pending.set(key,entry);
  return subscribe(entry,signal);
}

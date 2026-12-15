import {useEffect} from 'react';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {fetchChartArchive} from './chart-data.ts';

export const recentChartFrames:readonly ChartFrame[]=['1m','5m','15m'];
export const recentChartDepth=180;
const cache=new Map<string,{chart:Chart;loadedAt:number}>();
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
const keyFor=(id:string,frame:ChartFrame,at: number|undefined,panels:boolean)=>`${id}|${frame}|${at??'live'}|${panels}`;

export function readRecentChart(id:string,frame:ChartFrame,at?:number,panels=true,maxAge=300_000) {
  const full=cache.get(keyFor(id,frame,at,true));
  if(full&&Date.now()-full.loadedAt<=maxAge) return full.chart;
  if(panels) return;
  const price=cache.get(keyFor(id,frame,at,false));
  return price&&Date.now()-price.loadedAt<=maxAge?price.chart:undefined;
}

export function fetchRecentChart(id:string,frame:ChartFrame,at?:number,panels=true,signal?:AbortSignal) {
  signal?.throwIfAborted();
  const key=keyFor(id,frame,at,panels);
  const existing=pending.get(key)??pending.get(keyFor(id,frame,at,true));
  if(existing&&!existing.controller.signal.aborted)return subscribe(existing,signal);
  const fresh=readRecentChart(id,frame,at,panels,at===undefined?2_000:8_000);
  if(fresh) return Promise.resolve(fresh);
  const controller=new AbortController();
  const work=fetchChartArchive(id,undefined,controller.signal,frame,at,recentChartDepth,panels).then(chart=>{
    controller.signal.throwIfAborted();
    if(chart.bars.length&&!chart.history?.unavailable) {
      cache.delete(key);
      cache.set(key,{chart,loadedAt:Date.now()});
      if(cache.size>36) cache.delete(cache.keys().next().value!);
    }
    return chart;
  }).finally(()=>{if(pending.get(key)?.controller===controller)pending.delete(key);});
  const entry={work,controller,readers:0};
  pending.set(key,entry);
  return subscribe(entry,signal);
}

export function usePreloadCharts(id:string|undefined,frame:ChartFrame,at?:number,panels=true) {
  useEffect(()=>{
    if(!id) return;
    const instrumentId=id;
    let stopped=false;
    const timer=setTimeout(async()=>{
      for(const candidate of recentChartFrames) {
        if(stopped) break;
        if(candidate===frame||readRecentChart(instrumentId,candidate,at,panels)) continue;
        try {await fetchRecentChart(instrumentId,candidate,at,panels);}
        catch { /* An open chart can retry a failed preload. */ }
      }
    },250);
    return ()=>{stopped=true;clearTimeout(timer);};
  },[id,frame,at,panels]);
}

import {useVisibleEffect} from '../../visible-effect.ts';
import {withTimeout} from '../../request-signal.ts';
import {useRef,useState} from 'react';
import {frameMs,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {OiPoint} from '../../../../../packages/contracts/src/wire.ts';
import {api} from '../../api.ts';
import {mergeChartOi} from './chart-data.ts';

const empty:OiPoint[]=[];
// Coverage is defined by observations, never by successful HTTP requests.
// Walk backwards to the newest missing candle, then apply the exchange page limit.
export function missingOiWindow(frame:ChartFrame,from:number,before:number,points:OiPoint[],browser=false,
  deferred:ReadonlyMap<number,number>=new Map(),now=Date.now()){
  if(before<=from)return;
  const step=Math.max(frameMs(frame),frameMs('5m'));
  const bucket=(time:number)=>Math.floor(time/step)*step;
  const covered=new Set(points.filter(p=>p.time>=from&&p.time<before).map(p=>bucket(p.time)));
  const skip=(time:number)=>covered.has(time)||(deferred.get(time)??0)>now;
  let end=bucket(before-1);
  while(end>=bucket(from)&&skip(end))end-=step;
  if(end<bucket(from))return;
  const until=Math.min(before,end+step);
  const page=oiPage(frame,from,until,browser);
  let start=bucket(page);
  while(start<end&&skip(start))start+=step;
  return {from:Math.max(page,start),before:until};
}
// The archive is capped in exchange samples, not in displayed candles.
// One daily candle can span six 4h samples. Browser-only mode uses 200 five-minute samples.
export function oiPage(frame:ChartFrame,from:number,before:number,browser=false){
  const step=browser?frameMs('5m'):Math.min(frameMs('4h'),Math.max(frameMs(frame),frameMs('5m')));
  return Math.max(from,(Math.floor((before-1)/step)-(browser?199:499))*step);
}
export function useOiArchive(id:string,frame:ChartFrame,from?:number,at?:number,local:OiPoint[]=empty) {
  const scope=id+'|'+frame+'|'+(at??'live');
  const [snapshot,setSnapshot]=useState<{scope:string;points:OiPoint[]}>();
  const archive=useRef(snapshot);
  const available=useRef(local);
  available.current=local;
  useVisibleEffect(()=>{
    if(from===undefined) return;
    const start=from;
    const request=new AbortController();
    const browser=import.meta.env?.MODE==='browser';
    const step=Math.max(frameMs(frame),frameMs('5m'));
    const deferred=new Map<number,number>();
    let timer:ReturnType<typeof setTimeout>|undefined,pages=0;
    async function load() {
      const now=Date.now(),before=(at??now)+1;
      for(const [key,until] of deferred)if(until<=now)deferred.delete(key);
      const older=archive.current?.scope===scope?archive.current.points:empty;
      const range=missingOiWindow(frame,start,before,[...older,...available.current],browser,deferred,now);
      let delay=60000;
      if(range){
        try{
          const query=new URLSearchParams({instrumentId:id,frame,from:String(range.from),before:String(range.before)});
          const result=await api<OiPoint[]>('chart-oi?'+query,{signal:withTimeout(request.signal,12000)});
          if(request.signal.aborted)return;
          const points=result.filter(p=>p.time>=range.from&&p.time<range.before);
          if(points.length){
            archive.current={scope,points:mergeChartOi(older,points)};
            setSnapshot(archive.current);
          }
          // Keep moving through older pages even when one observation is unavailable.
          const present=new Set(points.map(p=>Math.floor(p.time/step)*step));
          for(let t=Math.floor(range.from/step)*step;t<range.before;t+=step){
            if(!present.has(t))deferred.set(t,now+(points.length&&t+step>=before?60000:300000));
          }
          if(points.length&&range.from>start)delay=++pages%8===0?30000:1200;
          // An empty recent page should not prevent checking older data.
          else if(!points.length&&range.from<=start&&at!==undefined)delay=300000;
        }catch{
          // Streams and stored samples remain visible while the exchange archive is unavailable.
          delay=30000;
        }
      }
      if(!request.signal.aborted&&(range||at===undefined||deferred.size))timer=setTimeout(()=>void load(),delay);
    }
    void load();
    return ()=>{request.abort();clearTimeout(timer);};
  },[id,frame,scope,from,at]);
  return snapshot?.scope===scope?snapshot.points:empty;
}

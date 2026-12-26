import {useVisibleEffect} from '../../visible-effect.ts';
import {withTimeout} from '../../request-signal.ts';
import {useRef,useState} from 'react';
import {frameMs,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {OiPoint} from '../../../../../packages/contracts/src/wire.ts';
import {api} from '../../api.ts';
import {mergeChartOi} from './chart-data.ts';

const empty:OiPoint[]=[];
// A chart needs one OI observation per displayed candle, at best every 5m.
// Trim a covered prefix and suffix, and never poll the entire archive again.
export function missingOiWindow(frame:ChartFrame,from:number,before:number,points:OiPoint[]){
  const step=Math.max(frameMs(frame),frameMs('5m'));
  const last=Math.floor((before-1)/step)*step;
  const covered=new Set(points.filter(p=>p.time>=from&&p.time<before).map(p=>Math.floor(p.time/step)*step));
  let start=Math.max(Math.floor(from/step)*step,last-499*step),end=last;
  while(start<=end&&covered.has(start))start+=step;
  while(end>=start&&covered.has(end))end-=step;
  if(end<start||before<=from)return;
  return {from:Math.max(from,start),before:Math.min(before,end+step)};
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
  const loaded=useRef<{scope:string;from:number;before:number}|undefined>(undefined);
  const available=useRef(local);
  available.current=local;
  useVisibleEffect(()=>{
    if(from===undefined) return;
    const start=from;
    const request=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined,retryHistoryAt=0,pages=0;
    async function load() {
      let success=false,more=false;
      try{
        const old=loaded.current?.scope===scope?loaded.current:undefined;
        const before=(at??Date.now())+1;
        const earlier=old&&start<old.from&&Date.now()>=retryHistoryAt;
        if(earlier)retryHistoryAt=Date.now()+300000;
        const lower=earlier||!old?start:Math.max(start,old.before-2*Math.max(frameMs(frame),frameMs('5m')));
        const end=earlier?old.from:before;
        const page=oiPage(frame,lower,end,import.meta.env?.MODE==='browser');
        const range=missingOiWindow(frame,page,end,available.current);
        if(range){
          const query=new URLSearchParams({instrumentId:id,frame,from:String(range.from),before:String(range.before)});
          const points=await api<OiPoint[]>('chart-oi?'+query,{signal:withTimeout(request.signal,12000)});
          if(request.signal.aborted)return;
          if(!points.length){
            if(at!==undefined)success=true;
            return;
          }
          setSnapshot(previous=>({scope,points:previous?.scope===scope?mergeChartOi(previous.points,points):points}));
        }
        if(earlier)retryHistoryAt=0;
        loaded.current={scope,from:old&&!earlier&&page<=old.before?Math.min(old.from,page):page,before:earlier?old.before:before};
        success=true;
        more=page>lower&&(!old||earlier||page>old.before);
        if(more)pages++;
      }catch{
        // Streams and stored samples remain visible while the exchange archive is unavailable.
      }finally{
        const delay=more?(pages%8===0?30000:1200):success?60_000:30_000;
        if(!request.signal.aborted&&(more||at===undefined||!success))timer=setTimeout(()=>void load(),delay);
      }
    }
    void load();
    return ()=>{request.abort();clearTimeout(timer);};
  },[id,frame,scope,from,at]);
  return snapshot?.scope===scope?snapshot.points:empty;
}

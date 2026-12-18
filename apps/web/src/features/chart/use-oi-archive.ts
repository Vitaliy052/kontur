import {useVisibleEffect} from '../../visible-effect.ts';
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
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function load() {
      let success=false;
      try{
        const old=loaded.current?.scope===scope?loaded.current:undefined;
        const before=(at??Date.now())+1;
        const earlier=old&&start<old.from;
        const lower=earlier||!old?start:Math.max(start,old.before-2*Math.max(frameMs(frame),frameMs('5m')));
        const range=missingOiWindow(frame,lower,earlier?old.from:before,available.current);
        if(!range){
          loaded.current={scope,from:start,before:earlier?old.before:before};
          success=true;
          return;
        }
        const query=new URLSearchParams({instrumentId:id,frame,from:String(range.from),before:String(range.before)});
        const points=await api<OiPoint[]>('chart-oi?'+query,{signal:request.signal});
        if(request.signal.aborted) return;
        success=true;
        loaded.current={scope,from:start,before:earlier?old.before:before};
        setSnapshot(previous=>({scope,points:previous?.scope===scope?mergeChartOi(previous.points,points):points}));
      }catch{
        // Streams and stored samples remain visible while the exchange archive is unavailable.
      }finally{
        if(!request.signal.aborted&&(at===undefined||!success)) timer=setTimeout(()=>void load(),success?60_000:15_000);
      }
    }
    void load();
    return ()=>{request.abort();clearTimeout(timer);};
  },[id,frame,scope,from,at]);
  return snapshot?.scope===scope?snapshot.points:empty;
}

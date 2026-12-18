import {useRef,useState} from 'react';
import {frameMs,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {ChartLayers} from '../../../../../packages/contracts/src/wire.ts';
import {api} from '../../api.ts';
import {withTimeout} from '../../request-signal.ts';
import {useVisibleEffect} from '../../visible-effect.ts';
import {mergeChartOi} from './chart-data.ts';

type Snapshot=ChartLayers & {scope:string;from:number;before:number};
const distinct=<T,>(items:T[],key:(item:T)=>string|number)=>[...new Map(items.map(item=>[key(item),item])).values()];

export function earlierLayerRange(bars:Pick<Bar,'openAt'>[],cursor:number,step:number,span:number){
  const last=bars.findLast(bar=>bar.openAt<cursor);
  if(!last)return;
  const before=Math.min(cursor,last.openAt+step);
  return {from:Math.max(bars[0].openAt,before-span),before};
}

// Load local overlays after prices. Extend a paginated chart at its edges,
// without rereading the whole archive on every live update.
export function useChartLayers(id:string,frame:ChartFrame,at:number|undefined,bars:Bar[],panels:boolean,enabled:boolean){
  const step=frameMs(frame),from=bars[0]?.openAt,last=bars.at(-1)?.openAt;
  const before=last===undefined?undefined:Math.min(last+step,at??Infinity);
  const span=Math.min(501*86400000,1500*step);
  // Re-evaluate the coverage when a previously skipped long gap is bridged.
  const holes=before!==undefined&&from!==undefined&&before-from>span?
    bars.flatMap((b,i)=>i&&b.openAt-bars[i-1].openAt>span?[bars[i-1].openAt,b.openAt]:[]):[];
  const scope=[id,frame,at??'live',panels,...holes].join('|');
  const latest=useRef<Snapshot|undefined>(undefined);
  const [snapshot,setSnapshot]=useState<Snapshot>();
  const [failure,setFailure]=useState('');
  useVisibleEffect(()=>{
    if(!enabled||from===undefined||before===undefined||from>=before)return;
    const start=from,end=before;
    const controller=new AbortController();
    const {signal}=controller;
    let timer:ReturnType<typeof setTimeout>;
    let current=latest.current;
    if(current?.scope!==scope||current.from>=end||current.before<=start)current=undefined;
    async function read(left:number,right:number){
      const params=new URLSearchParams({instrumentId:id,frame,from:String(left),before:String(right),panels:panels?'1':'0'});
      const data=await api<ChartLayers>('chart-layers?'+params,{signal:withTimeout(signal,8000)});
      signal.throwIfAborted();
      if(data.instrumentId!==id)throw Error('Получены данные другого инструмента');
      const old=current;
      current={scope,instrumentId:id,from:Math.max(start,Math.min(left,old?.from??left)),before:Math.max(right,old?.before??right),
        oi:mergeChartOi(old?.oi,data.oi).filter(p=>p.time>=start),
        liq:distinct([...(old?.liq??[]),...data.liq],p=>p.time).filter(p=>p.time>=start),
        signals:distinct([...(old?.signals??[]),...data.signals],s=>s.id).filter(s=>s.marketAt>=start),
        gaps:distinct([...(old?.gaps??[]),...(data.gaps??[])],g=>[g.startAt,g.endAt,g.reason].join('|')).filter(g=>g.endAt>=start)};
      latest.current=current;
      setSnapshot(current);setFailure('');
    }
    async function load(refresh=false){
      try{
        if(!current)await read(Math.max(start,end-span),end);
        else if(refresh||current.before<end){
          const left=Math.max(start,current.before-step);
          if(end-left>span)current=undefined;
          await read(Math.max(left,end-span),end);
        }
        while(current&&current.from>start){
          const previous=earlierLayerRange(bars,current.from,step,span);
          if(!previous)break;
          await read(previous.from,previous.before);
        }
        if(at===undefined&&!signal.aborted)timer=setTimeout(()=>void load(true),60_000);
      }catch{
        if(signal.aborted)return;
        setFailure(scope);
        timer=setTimeout(()=>void load(true),15_000);
      }
    }
    void load();
    return ()=>{clearTimeout(timer);controller.abort();};
  },[enabled,scope,id,frame,at,panels,from,before,step,span]);
  const data=snapshot?.scope===scope?snapshot:undefined;
  const ready=!!data&&from!==undefined&&before!==undefined&&data.from<=from&&data.before>=before;
  return {data,ready,failed:failure===scope};
}

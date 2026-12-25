import {useEffect,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {withTimeout} from '../../request-signal.ts';
import {fetchChartArchive} from '../chart/chart-data.ts';
import {batch,closedSlots,count,latestIndex,type Range,type View} from './timeline.ts';

type Query={id:string;frame:ChartFrame;range:Range};
type Block=(Bar|undefined)[];
type Archive={
  query:Query;blocks:Map<number,Block>;oldest:number;exhausted:boolean;
  sample?:Bar;tickSize?:string;error?:string;
};

// Negative indices keep the original time origin stable as older pages arrive.
export const blockAt=(i:number)=>Math.floor(i/batch)*batch;
export function useArchive(query:Query,view:View,position:number,speed=0){
  const [stored,setStored]=useState<Archive>();
  const data=stored?.query===query?stored:undefined;
  const {id,frame,range}=query;
  const [,refresh]=useState(0);
  const latest=latestIndex(range);
  useEffect(()=>{
    const untilNext=range.start+(latest+1)*range.step-Date.now();
    const timer=setTimeout(()=>refresh(n=>n+1),Math.max(100,untilNext+1000));
    return ()=>clearTimeout(timer);
  },[range,latest]);
  const oldest=data?.oldest??count;
  const ready=!!data?.blocks.size;
  const floor=data?.exhausted?oldest:oldest-batch;
  const visibleStart=blockAt(Math.floor(view.from));
  // At high speed request at least three seconds ahead, even at maximum zoom.
  const padding=Math.max(Math.ceil(speed*3),Math.min(96,Math.ceil(view.span*.4)));
  const visibleEnd=blockAt(Math.min(latest-1,Math.floor(view.from+view.span)+padding));
  const cursorBlock=blockAt(Math.floor(position)-1);
  const needed=new Set<number>([cursorBlock]);
  for(let i=visibleStart;i<=visibleEnd;i+=batch)needed.add(i);
  if(view.from-oldest<Math.min(96,view.span*.3))needed.add(oldest-batch);
  const blockLength=(i:number)=>Math.min(batch,latest-i);
  const next=ready?[...needed].find(i=>i>=floor&&i<latest&&(data?.blocks.get(i)?.length??0)<blockLength(i)):count-batch;
  const length=next===undefined?0:blockLength(next);
  const request=data?.error?undefined:next;
  useEffect(()=>{
    if(request===undefined)return;
    const controller=new AbortController();
    const end=range.start+(request+length)*range.step;
    const signal=withTimeout(controller.signal,30000);
    // Each batch has its own historical cutoff, independent of today's archive window.
    fetchChartArchive(id,end,signal,frame,end,length,false).then(chart=>{
      if(controller.signal.aborted)return;
      const slots=closedSlots(chart.bars,range,request,length);
      const sample=slots.find(b=>b!==undefined);
      if(!sample&&chart.history?.unavailable)throw Error('Архив биржи недоступен.');
      if(!sample&&!ready)throw Error('За этот период нет закрытых свечей.');
      if(!sample&&request<oldest){
        setStored(prev=>prev?.query===query?{...prev,exhausted:true}:prev);
        return;
      }
      setStored(prev=>{
        const current=prev?.query===query?prev:undefined;
        const blocks=new Map(current?.blocks);
        blocks.set(request,slots);
        // Keep the replay head and the viewport resident, even when far apart.
        for(const offset of blocks.keys()){
          if(blocks.size<=16)break;
          if(!needed.has(offset)&&offset!==request)blocks.delete(offset);
        }
        return {query,blocks,oldest:Math.min(oldest,request),sample:current?.sample??sample,
          tickSize:chart.tickSize??current?.tickSize,exhausted:!!current?.exhausted||end<=batch*range.step};
      });
    }).catch(error=>{
      if(controller.signal.aborted)return;
      const message=error.message==='За этот период нет закрытых свечей.'?error.message:'Не удалось получить историю.';
      setStored(prev=>prev?.query===query?{...prev,error:message}:
        {query,blocks:new Map(),oldest:count,exhausted:false,error:message});
    });
    return ()=>controller.abort();
  },[query,request,length]);
  const barAt=(i:number)=>{
    const start=blockAt(i);
    return data?.blocks.get(start)?.[i-start];
  };
  const retry=()=>setStored(prev=>prev&&({...prev,error:undefined}));
  const playBlock=blockAt(Math.floor(position));
  let buffered=playBlock+(data?.blocks.get(playBlock)?.length??0);
  if(buffered===playBlock+batch)buffered+=data?.blocks.get(buffered)?.length??0;
  return {ready,floor,oldest,latest,buffered,barAt,loading:request!==undefined,retry,error:data?.error,
    exhausted:data?.exhausted,sample:data?.sample,tickSize:data?.tickSize};
}

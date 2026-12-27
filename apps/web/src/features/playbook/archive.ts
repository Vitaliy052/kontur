import {useEffect,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {isSeconds,utcDay,type PlaybookFrame,type SecondFrame,type SecondPage} from '../../../../../packages/contracts/src/playbook.ts';
import {api} from '../../api.ts';
import {withTimeout} from '../../request-signal.ts';
import {fetchChartArchive} from '../chart/chart-data.ts';
import {batch,closedSlots,count,latestIndex,type Range,type View} from './timeline.ts';

type Query={id:string;frame:PlaybookFrame;range:Range};
// Keep only completed pages for this mounted playbook. Their absolute
// cutoffs remain valid when the user jumps between dates or intervals.
function createReader(){
  const pages=new Map<string,SecondPage>();
  return async(id:string,frame:SecondFrame,end:number,length:number,signal:AbortSignal)=>{
    const params=new URLSearchParams({instrumentId:id,frame,before:String(end),limit:String(length)});
    const key=params.toString();
    const cached=pages.get(key);
    if(cached){
      pages.delete(key);
      pages.set(key,cached);
      return cached;
    }
    const page=await api<SecondPage>('playbook/seconds?'+key,{signal});
    signal.throwIfAborted();
    if(page.instrumentId!==id||!Array.isArray(page.bars))throw Error('Получена история другого инструмента.');
    pages.set(key,page);
    if(pages.size>12)pages.delete(pages.keys().next().value!);
    return page;
  };
}
type Block=(Bar|undefined)[];
type Archive={
  query:Query;blocks:Map<number,Block>;oldest:number;exhausted:boolean;
  sample?:Bar;tickSize?:string;errors?:Map<number,string>;retryAt?:number;aggregated?:boolean;
};

// Negative indices keep the original time origin stable as older pages arrive.
export const blockAt=(i:number,size=batch)=>Math.floor(i/size)*size;

export function selectionTurnover(blocks:Map<number,Block>|undefined,range:Range,position:number,first:number,last:number){
  if(!blocks||last>=Math.floor(position))return null;
  let sum=0;
  for(let i=first;i<=last;i++){
    const start=blockAt(i,range.pageSize),page=blocks.get(start);
    if(!page||i-start>=page.length)return null;
    const bar=page[i-start];
    // An empty slot in a complete trade page means no executions. Minute
    // history may instead contain gaps in coverage.
    if(!bar&&range.step<60000)continue;
    if(!bar||!Number.isFinite(+bar.turnover))return null;
    sum+=+bar.turnover;
  }
  return sum;
}
export function useArchive(query:Query,view:View,position:number,speed=0){
  const [stored,setStored]=useState<Archive>();
  const [seconds]=useState(createReader);
  const data=stored?.query===query?stored:undefined;
  const {id,frame,range}=query;
  const batch=range.pageSize;
  const block=(i:number)=>blockAt(i,batch);
  const short=batch<480;
  const [,refresh]=useState(0);
  const second=isSeconds(frame);
  const unpublished=second&&range.end>utcDay(Date.now());
  const latest=latestIndex(range);
  useEffect(()=>{
    const untilNext=second?utcDay(Date.now())+86400000-Date.now():range.start+(latest+1)*range.step-Date.now();
    const timer=setTimeout(()=>refresh(n=>n+1),Math.max(100,untilNext+1000));
    return ()=>clearTimeout(timer);
  },[range,latest,second]);
  const oldest=data?.oldest??count;
  const ready=!!data?.blocks.size;
  const floor=data?.exhausted?oldest:oldest-batch;
  const visibleStart=block(Math.floor(view.from));
  // At high speed request at least three seconds ahead, even at maximum zoom.
  const padding=Math.max(Math.ceil(speed*3),Math.min(96,Math.ceil(view.span*.4)));
  // Hidden candles on a paused chart must not trigger a new daily download.
  const cursorEnd=Math.floor(position)-1;
  const through=second?cursorEnd+(speed&&!short?padding:0):Math.floor(view.from+view.span)+padding;
  const visibleEnd=block(Math.min(latest-1,through));
  const cursorBlock=block(Math.floor(position)-1);
  const needed=new Set<number>([cursorBlock]);
  // Playback pauses at a failed page boundary. Keep the error and an explicit
  // retry visible without starting speculative downloads while paused.
  const next=block(Math.floor(position));
  if(second&&next!==cursorBlock&&(data?.errors?.has(next)||data?.retryAt===next))needed.add(next);
  if(short&&speed&&cursorBlock+batch<latest)needed.add(cursorBlock+batch);
  for(let i=visibleStart;i<=visibleEnd;i+=batch)needed.add(i);
  if(!second&&view.from-oldest<Math.min(96,view.span*.3))needed.add(oldest-batch);
  const blockLength=(i:number)=>Math.min(batch,latest-i);
  const offsets=ready?[...needed]:[count-batch];
  const failed=offsets.find(i=>data?.errors?.has(i));
  const error=failed===undefined?undefined:data?.errors?.get(failed);
  const request=unpublished?undefined:offsets.find(i=>!data?.errors?.has(i)&&i>=floor&&i<latest&&
    (data?.blocks.get(i)?.length??0)<blockLength(i));
  const length=request===undefined?0:blockLength(request);
  useEffect(()=>{
    if(request===undefined)return;
    const controller=new AbortController();
    const end=range.start+(request+length)*range.step;
    const signal=withTimeout(controller.signal,second?135000:30000);
    // Each batch has its own historical cutoff, independent of today's archive window.
    const read:Promise<SecondPage&{history?:{unavailable?:boolean}}>=second
      ?seconds(id,frame,end,length,signal):fetchChartArchive(id,end,signal,frame,end,length,false);
    read.then(chart=>{
      if(controller.signal.aborted)return;
      const slots=closedSlots(chart.bars,range,request,length);
      const sample=slots.find(b=>b!==undefined);
      if(!sample&&chart.history?.unavailable)throw Error('Архив биржи недоступен.');
      if(!sample&&!second&&!ready)throw Error('За этот период нет закрытых свечей.');
      if(!sample&&!second&&request<oldest){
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
        return {query,blocks,errors:current?.errors,aggregated:chart.aggregated||current?.aggregated,
          oldest:Math.min(oldest,request),sample:current?.sample??sample,
          tickSize:chart.tickSize??current?.tickSize,exhausted:!!current?.exhausted||end<=batch*range.step};
      });
    }).catch(error=>{
      if(controller.signal.aborted)return;
      const message=signal.aborted?'Загрузка истории заняла слишком много времени.':
        second&&error.status===404&&error.message==='Ошибка запроса'?'Для секундных свечей нужен перезапуск сервера.':
        (second&&error.status||error.message==='За этот период нет закрытых свечей.')?error.message:'Не удалось получить историю.';
      setStored(prev=>{
        const current=prev?.query===query?prev:{query,blocks:new Map<number,Block>(),oldest:count,exhausted:false,errors:undefined};
        const errors=new Map(current.errors);
        errors.set(request,message);
        if(errors.size>16)errors.delete(errors.keys().next().value!);
        return {...current,errors};
      });
    });
    return ()=>controller.abort();
  },[query,request,length,seconds]);
  const barAt=(i:number)=>{
    const start=block(i);
    return data?.blocks.get(start)?.[i-start];
  };
  const turnover=(first:number,last:number)=>selectionTurnover(data?.blocks,range,position,first,last);
  const retry=()=>setStored(prev=>prev&&({...prev,errors:undefined,retryAt:failed}));
  const playBlock=block(Math.floor(position));
  let buffered=playBlock+(data?.blocks.get(playBlock)?.length??0);
  if(buffered===playBlock+batch)buffered+=data?.blocks.get(buffered)?.length??0;
  return {ready,floor,oldest,latest,buffered,barAt,turnover,loading:request!==undefined,retry,error,unpublished,
    aggregated:data?.aggregated,short,exhausted:data?.exhausted,sample:data?.sample,tickSize:data?.tickSize};
}

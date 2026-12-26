import {useEffect,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {FormationList,TrendFilters,LineFilters} from '../../../../../packages/contracts/src/formations.ts';
import {useVisibleEffect} from '../../visible-effect.ts';
import {api} from '../../api.ts';
import {withTimeout} from '../../request-signal.ts';

export function useFormations(active:boolean,{day,quarter,move,surge,min,max,distance,contacts,score}:TrendFilters&LineFilters){
  const query=new URLSearchParams({day:String(day),quarter:String(quarter),move:String(move),surge:surge?'1':'0',
    min:String(min),max:String(max),distance:String(distance),contacts:String(contacts),score:String(score)}).toString();
  const [list,setList]=useState<FormationList&{query:string}>();
  const [error,setError]=useState(false);
  useVisibleEffect(()=>{
    if(!active)return;
    const controller=new AbortController();
    let timer:number;
    async function refresh(){
      try{
        const data=await api<FormationList>('formations?'+query,{signal:withTimeout(controller.signal,8000)});
        if(controller.signal.aborted)return;
        setList(old=>{
          const order=new Map(old?.items.map((item,i)=>[item.id,i]));
          const rank=(id:string)=>order.get(id)??Infinity;
          data.items.sort((a,b)=>rank(a.id)-rank(b.id)||(b.score??0)-(a.score??0)||a.distance-b.distance);
          return {...data,query};
        });
        setError(false);
      }catch{if(!controller.signal.aborted)setError(true);}
      if(!controller.signal.aborted)timer=window.setTimeout(refresh,3000);
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[active,query]);
  return {list:list?.query===query?list:undefined,error};
}

type Windows=Record<string,Bar[]>;
export function useFormationBars(active:boolean,ids:string){
  const [bars,setBars]=useState<Windows>({});
  const [failed,setFailed]=useState(false);
  useEffect(()=>{setFailed(false);},[ids]);
  useVisibleEffect(()=>{
    if(!active||!ids)return;
    const controller=new AbortController();
    let timer:number,cache:Windows|undefined,cycles=0;
    async function refresh(){
      try{
        const tail=cache&&cycles%20!==0;
        const params=new URLSearchParams({ids});
        if(tail)params.set('tail','1');
        const result=await api<{bars:Windows}>('formations/bars?'+params,
          {signal:withTimeout(controller.signal,8000)});
        if(controller.signal.aborted)return;
        const next:Windows={};
        for(const id of ids.split(',')){
          const data=result.bars[id],old=cache?.[id];
          if(!data?.length)continue;
          if(tail){
            if(!old||data[0].openAt>old.at(-1)!.openAt+60000)continue;
            next[id]=old.filter(b=>b.openAt<data[0].openAt).concat(data).slice(-541);
          }else next[id]=data;
        }
        const incomplete=Object.keys(next).length!==ids.split(',').length;
        cache=incomplete?undefined:next;
        cycles++;setBars(next);setFailed(incomplete);
      }catch{cache=undefined;if(!controller.signal.aborted)setFailed(true);}
      if(!controller.signal.aborted)timer=window.setTimeout(refresh,3000);
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[active,ids]);
  return {bars,failed};
}

import {whileVisible} from '../../visible-effect.ts';
import {useEffect,useRef,useState} from 'react';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {frameBucket,frameMs} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {fetchChartArchive,mergeChartBars,mergeChartOi} from './chart-data.ts';
import {loadVisibleChart,retryDelay} from './chart-loading.ts';
import {fetchRecentChart,readRecentChart,rememberChart} from './recent-chart.ts';

export function useChartHistory(id:string,frame:ChartFrame,depth:number,enabled=true,panels=false,refreshCurrent=true,at?:number,days?:number,visible=true,initial?:Chart) {
  const key=id+'|'+frame+'|'+depth+'|'+panels+'|'+(at??'now')+'|'+(days??'default');
  const warmed=readRecentChart(id,frame,at,panels,300_000,depth,days);
  const [state,setState]=useState<{key:string;chart?:Chart;unavailable:boolean;refreshing?:boolean}>();
  const [status,setStatus]=useState('');
  const currentEnabled=useRef(refreshCurrent);
  currentEnabled.current=refreshCurrent;
  const supplied=useRef(initial);
  supplied.current=initial;
  useEffect(()=>{
    if(!enabled||!visible) return;
    let next:ReturnType<typeof setTimeout>;
    let failures=0;
    const seed=supplied.current??readRecentChart(id,frame,at,panels,300_000,depth,days);
    if(seed) setState({key,chart:seed,unavailable:false,refreshing:!supplied.current});
    let gotHistory=!!supplied.current;
    let coveredThrough=gotHistory?seed?.history?.asOf??Date.now():undefined;
    let previous=seed;
    async function refresh(controller:AbortController) {
      const again=()=>void refresh(controller);
      const requestedAt=at??Date.now();
      // A successful full request establishes coverage even for a short new
      // listing or a genuine upstream gap. Only time missed since that query
      // can exceed the current + two closed candles returned by a tail poll.
      const repair=coveredThrough===undefined||
        frameBucket(requestedAt,frame)-frameBucket(coveredThrough,frame)>=3*frameMs(frame);
      if(repair)setState(prev=>prev?.key===key&&!prev.unavailable?{...prev,refreshing:true}:prev);
      if(gotHistory&&!currentEnabled.current&&!repair) {
        next=setTimeout(again,8000);
        return;
      }
      try{
        const chart=await loadVisibleChart(id,controller.signal,setStatus,()=>repair?
          fetchRecentChart(id,frame,at,panels,controller.signal,depth,days):
          fetchChartArchive(id,undefined,controller.signal,frame,at,3,panels),failures>0);
        if(controller.signal.aborted) return;
        const unavailable=chart.history?.unavailable??false;
        if(unavailable)failures++;
        else {
          failures=0;
          gotHistory=true;
          coveredThrough=Math.min(requestedAt,chart.history?.asOf??requestedAt);
        }
        // Full recovery replaces the window. Only successful tail reads
        // advance a reusable snapshot, including its cursor and panel data.
        if(!previous||repair&&!unavailable)previous=chart;
        else {
          const bars=mergeChartBars(previous.bars,chart.bars).slice(-depth);
          const combined={...chart,history:previous.history&&{
            ...previous.history,asOf:chart.history?.asOf??previous.history.asOf},
            bars,oi:panels?mergeChartOi(previous.oi,chart.oi).filter(point=>point.time>=(bars[0]?.openAt??Infinity)):chart.oi,
            signals:chart.signals.length?[...new Map([...previous.signals,...chart.signals].map(signal=>[signal.id,signal])).values()]:previous.signals};
          previous=combined;
          if(!unavailable)rememberChart(id,frame,at,panels,depth,days,combined,requestedAt);
        }
        setState({key,chart:previous,unavailable});
      }catch{
        if(controller.signal.aborted)return;
        failures++;
        setState(prev=>({key,chart:prev?.key===key?prev.chart:undefined,unavailable:true}));
      }finally{
        if(!controller.signal.aborted){
          const delay=failures?retryDelay(failures):8000;
          setStatus(failures?'Повторю через '+delay/1000+' с':'');
          if(!gotHistory||at===undefined)next=setTimeout(again,delay);
        }
      }
    }
    let first=true;
    return whileVisible(()=>{
      if(gotHistory&&at!==undefined) return;
      const controller=new AbortController();
      if(first&&gotHistory)next=setTimeout(()=>void refresh(controller),8000);
      else void refresh(controller);
      first=false;
      return ()=>{clearTimeout(next);controller.abort();};
    });
  },[id,frame,depth,key,enabled,panels,at,days,visible]);
  return enabled?{...(state?.key===key?state:{key,chart:warmed,unavailable:false,refreshing:true}),status}:undefined;
}

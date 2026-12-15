import {whileVisible} from '../../visible-effect.ts';
import {useEffect,useRef,useState} from 'react';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {frameBucket,frameMs} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {fetchChartArchive,mergeChartBars,mergeChartOi} from './chart-data.ts';
import {loadVisibleChart,retryDelay} from './chart-loading.ts';
import {fetchRecentChart,readRecentChart,recentChartDepth,recentChartFrames} from './recent-chart.ts';

export function useChartHistory(id:string,frame:ChartFrame,depth:number,enabled=true,panels=false,refreshCurrent=true,at?:number,days?:number,visible=true) {
  const key=id+'|'+frame+'|'+depth+'|'+panels+'|'+(at??'now')+'|'+(days??'default');
  const shared=days===undefined&&depth===recentChartDepth&&recentChartFrames.includes(frame);
  const warmed=shared?readRecentChart(id,frame,at,panels):undefined;
  const [state,setState]=useState<{key:string;chart?:Chart;unavailable:boolean}>();
  const [status,setStatus]=useState('');
  const currentEnabled=useRef(refreshCurrent);
  currentEnabled.current=refreshCurrent;
  useEffect(()=>{
    if(!enabled||!visible) return;
    let next:ReturnType<typeof setTimeout>;
    let failures=0;
    const seed=shared?readRecentChart(id,frame,at,panels):undefined;
    if(seed) setState({key,chart:seed,unavailable:false});
    let gotHistory=false;
    let coveredThrough:number|undefined;
    async function refresh(controller:AbortController) {
      const again=()=>void refresh(controller);
      const requestedAt=at??Date.now();
      // A successful full request establishes coverage even for a short new
      // listing or a genuine upstream gap. Only time missed since that query
      // can exceed the current + two closed candles returned by a tail poll.
      const repair=coveredThrough===undefined||
        frameBucket(requestedAt,frame)-frameBucket(coveredThrough,frame)>=3*frameMs(frame);
      if(gotHistory&&!currentEnabled.current&&!repair) {
        next=setTimeout(again,8000);
        return;
      }
      try{
        const chart=await loadVisibleChart(id,controller.signal,setStatus,()=>!gotHistory&&shared?fetchRecentChart(id,frame,at,panels,controller.signal):
          fetchChartArchive(id,undefined,controller.signal,frame,at,repair?depth:3,panels,repair?days:undefined),failures>0);
        if(controller.signal.aborted) return;
        const unavailable=chart.history?.unavailable??false;
        if(unavailable)failures++;
        else {
          failures=0;
          gotHistory=true;
          coveredThrough=Math.min(requestedAt,chart.history?.asOf??requestedAt);
        }
        setState(prev=>{
          const previous=prev?.key===key?prev.chart:undefined;
          // A successful full request replaces its window. Merging would keep
          // disconnected old bars after offline time and stale unavailable
          // metadata after an HTTP200 upstream failure.
          if(!previous||repair&&!unavailable) return {key,chart,unavailable};
          const bars=mergeChartBars(previous.bars,chart.bars).slice(-depth);
          const combined={...chart,history:previous.history&&{
            ...previous.history,asOf:chart.history?.asOf??previous.history.asOf},
            bars,oi:panels?mergeChartOi(previous.oi,chart.oi).filter(point=>point.time>=(bars[0]?.openAt??Infinity)):chart.oi,
            signals:chart.signals.length?[...new Map([...previous.signals,...chart.signals].map(signal=>[signal.id,signal])).values()]:previous.signals};
          return {key,unavailable,chart:combined};
        });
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
    return whileVisible(()=>{
      if(gotHistory&&at!==undefined) return;
      const controller=new AbortController();
      void refresh(controller);
      return ()=>{clearTimeout(next);controller.abort();};
    });
  },[id,frame,depth,key,enabled,panels,shared,at,days,visible]);
  return enabled?{...(state?.key===key?state:{key,chart:warmed,unavailable:false}),status}:undefined;
}

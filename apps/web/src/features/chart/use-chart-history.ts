import {useEffect,useRef,useState} from 'react';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {fetchChartArchive,mergeChartBars,mergeChartOi} from './chart-data.ts';
import {fetchRecentChart,readRecentChart,recentChartDepth,recentChartFrames} from './recent-chart.ts';

export function useChartHistory(id:string,frame:ChartFrame,depth:number,enabled=true,panels=false,refreshCurrent=true,at?:number,days?:number) {
  const key=id+'|'+frame+'|'+depth+'|'+panels+'|'+(at??'now')+'|'+(days??'default');
  const shared=days===undefined&&depth===recentChartDepth&&recentChartFrames.includes(frame);
  const warmed=shared?readRecentChart(id,frame,at,panels):undefined;
  const [state,setState]=useState<{key:string;chart?:Chart;unavailable:boolean}>();
  const currentEnabled=useRef(refreshCurrent);
  currentEnabled.current=refreshCurrent;
  useEffect(()=>{
    if(!enabled) return;
    const controller=new AbortController();
    let next:ReturnType<typeof setTimeout>;
    const seed=shared?readRecentChart(id,frame,at,panels):undefined;
    if(seed) setState({key,chart:seed,unavailable:false});
    let gotHistory=false;
    async function refresh() {
      if(gotHistory&&!currentEnabled.current) {
        next=setTimeout(()=>void refresh(),8000);
        return;
      }
      try{
        const chart=!gotHistory&&shared?await fetchRecentChart(id,frame,at,panels):
          await fetchChartArchive(id,undefined,controller.signal,frame,at,gotHistory?3:depth,panels,gotHistory?undefined:days);
        if(controller.signal.aborted) return;
        const unavailable=chart.history?.unavailable??false;
        if(chart.bars.length&&!unavailable) gotHistory=true;
        setState(prev=>{
          const previous=prev?.key===key?prev.chart:undefined;
          if(!previous) return {key,chart,unavailable};
          const bars=mergeChartBars(previous.bars,chart.bars).slice(-depth);
          return {key,unavailable,chart:{...chart,history:previous.history&&{
            ...previous.history,asOf:chart.history?.asOf??previous.history.asOf},
            bars,oi:panels?mergeChartOi(previous.oi,chart.oi).filter(point=>point.time>=(bars[0]?.openAt??Infinity)):chart.oi,
            signals:chart.signals.length?[...new Map([...previous.signals,...chart.signals].map(signal=>[signal.id,signal])).values()]:previous.signals}};
        });
      }catch{
        if(!controller.signal.aborted) setState(prev=>({key,chart:prev?.key===key?prev.chart:undefined,unavailable:true}));
      }finally{
        if(!controller.signal.aborted&&(!gotHistory||at===undefined&&frame!=='3m'))next=setTimeout(()=>void refresh(),8000);
      }
    }
    void refresh();
    return ()=>{clearTimeout(next);controller.abort();};
  },[id,frame,depth,key,enabled,panels,shared,at,days]);
  return enabled?(state?.key===key?state:warmed&&{key,chart:warmed,unavailable:false}):undefined;
}

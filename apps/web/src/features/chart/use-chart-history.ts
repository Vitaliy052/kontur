import {useEffect,useState} from 'react';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {fetchChartArchive,mergeChartBars} from './chart-data.ts';

export function useChartHistory(id:string,frame:ChartFrame,depth:number,enabled=true,panels=false) {
  const key=id+'|'+frame+'|'+depth+'|'+panels;
  const [state,setState]=useState<{key:string;chart?:Chart;unavailable:boolean}>();
  useEffect(()=>{
    if(!enabled) return;
    const controller=new AbortController();
    let next:ReturnType<typeof setTimeout>;
    let gotHistory=false;
    async function refresh() {
      try{
        const chart=await fetchChartArchive(id,undefined,controller.signal,frame,undefined,gotHistory?3:depth,panels);
        if(controller.signal.aborted) return;
        const unavailable=chart.history?.unavailable??false;
        if(chart.bars.length&&!unavailable) gotHistory=true;
        setState(prev=>{
          const previous=prev?.key===key?prev.chart:undefined;
          if(!previous) return {key,chart,unavailable};
          return {key,unavailable,chart:{...chart,history:previous.history&&{
            ...previous.history,asOf:chart.history?.asOf??previous.history.asOf},
            bars:mergeChartBars(previous.bars,chart.bars).slice(-depth),
            signals:chart.signals.length?[...new Map([...previous.signals,...chart.signals].map(signal=>[signal.id,signal])).values()]:previous.signals}};
        });
      }catch{
        if(!controller.signal.aborted) setState(prev=>({key,chart:prev?.key===key?prev.chart:undefined,unavailable:true}));
      }finally{
        if(!controller.signal.aborted&&(frame!=='3m'||!gotHistory)) next=setTimeout(()=>void refresh(),8000);
      }
    }
    void refresh();
    return ()=>{clearTimeout(next);controller.abort();};
  },[id,frame,depth,key,enabled,panels]);
  return enabled&&state?.key===key?state:undefined;
}

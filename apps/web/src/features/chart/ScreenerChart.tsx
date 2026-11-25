import {useEffect,useMemo,useRef,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import {MarketChart} from './MarketChart.tsx';
import {fetchChartArchive,mergeChartBars} from './chart-data.ts';

const empty:Bar[]=[];
type History={bars:Bar[];signals:Signal[];nextBefore:number|null};

export function ScreenerChart({id,chart,signals}:{id:string;chart?:Chart;signals:Signal[]}) {
  const [history,setHistory]=useState<History>();
  const request=useRef<AbortController|null>(null);
  const retryAfter=useRef(0);
  useEffect(()=>()=>request.current?.abort(),[]);
  const current=chart?.bars??empty;
  const bars=useMemo(()=>history?.bars.length?mergeChartBars(history.bars,current):current,[history?.bars,current]);
  const before=history?history.nextBefore:current[0]?.openAt;
  const markers=[...(history?.signals??[]),...signals];

  async function loadEarlier() {
    if(before==null||request.current||Date.now()<retryAfter.current) return;
    const controller=new AbortController();
    request.current=controller;
    try{
      const page=await fetchChartArchive(id,before,controller.signal);
      if(controller.signal.aborted) return;
      if(page.history?.unavailable) {
        retryAfter.current=Date.now()+8000;
        return;
      }
      setHistory(prior=>({
        bars:mergeChartBars(page.bars,prior?.bars),
        signals:[...page.signals,...prior?.signals??[]],
        nextBefore:page.history?.nextBefore??null,
      }));
    }catch{
      retryAfter.current=Date.now()+8000;
    }finally{
      request.current=null;
    }
  }

  const earlier=before==null?undefined:()=>void loadEarlier();
  return <MarketChart bars={bars} signals={markers} tickSize={chart?.tickSize}
    onEarlier={earlier} onZoomOut={history?undefined:earlier}/>;
}

import {useEffect,useMemo,useRef,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {MarketChart,type SharedChartZoom} from '../chart/MarketChart.tsx';
import {fetchChartArchive,mergeChartBars} from '../chart/chart-data.ts';
import {loadVisibleChart,retryDelay,useChartVisibility} from '../chart/chart-loading.ts';
import {FormationContext,formationDepth,formationFrame,type FormationView} from './formation-overlay.ts';

type Archive={bars:Bar[];before:number|null};
export function FormationPlot({item,bars:seed,depth,zoom,onExpand}:FormationView&{
  depth?:number;zoom?:SharedChartZoom;onExpand:()=>void;
}){
  const {visible,observe}=useChartVisibility();
  const frame=formationFrame(item);
  const [archive,setArchive]=useState<Archive>();
  const [failed,setFailed]=useState(false);
  const request=useRef<AbortController|null>(null);
  const retry=useRef({after:0,count:0});
  const previous=useRef(seed);
  useEffect(()=>()=>request.current?.abort(),[visible]);
  // The live endpoint slides by one minute. Retain the closed candles between
  // the archive and the moving left edge even during a slow first request.
  useEffect(()=>{
    const old=previous.current;
    previous.current=seed;
    if(old[0].openAt>=seed[0].openAt)return;
    const rolled=old.filter(b=>b.final&&b.openAt<seed[0].openAt);
    setArchive(prior=>prior?{...prior,bars:mergeChartBars(prior.bars,rolled)}:undefined);
  },[seed]);
  const bars=useMemo(()=>archive?mergeChartBars(archive.bars,seed):seed,[archive,seed]);
  const before=archive?archive.before:seed[0].openAt;
  async function earlier(){
    if(!visible||before===null||request.current||Date.now()<retry.current.after)return;
    const controller=new AbortController();
    request.current=controller;
    const {signal}=controller;
    try{
      const data=await loadVisibleChart(item.instrument,signal,()=>{},()=>
        fetchChartArchive(item.instrument,before,signal,frame,undefined,500,false));
      if(signal.aborted)return;
      if(data.history?.unavailable)throw Error('History unavailable');
      const cursor=data.history?.nextBefore;
      const closed=data.bars.filter(b=>b.final&&b.openAt<before);
      setArchive(prior=>({
        bars:mergeChartBars(closed,prior?.bars??seed.filter(b=>b.final)),
        before:closed.length&&cursor!=null&&cursor<before?cursor:null,
      }));
      retry.current={after:0,count:0};
      setFailed(false);
    }catch{
      if(signal.aborted)return;
      retry.current.after=Date.now()+retryDelay(++retry.current.count);
      setFailed(true);
    }finally{request.current=null;}
  }
  return <FormationContext.Provider value={{item,bars}}>
    <MarketChart instrument={item.instrument} key={depth??'auto'} bars={bars} signals={[]} frame={frame} fitInitialWindow windowBars={depth??formationDepth(item)}
      visibilityRef={observe} onEarlier={before===null?undefined:earlier} onZoomOut={!archive||failed?earlier:undefined}
      historyUnavailable={failed} sharedZoom={zoom} onExpand={onExpand}/>
  </FormationContext.Provider>;
}

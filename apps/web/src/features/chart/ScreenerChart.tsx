import {useEffect,useMemo,useRef,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {MarketChart} from './MarketChart.tsx';
import {fetchChartArchive,mergeChartBars} from './chart-data.ts';
import {useNativeChart} from './use-native-chart.ts';

const empty:Bar[]=[];
type History={bars:Bar[];signals:Signal[];nextBefore:number|null};

export function ScreenerChart({id,chart,signals,frame='3m'}:{id:string;chart?:Chart;signals:Signal[];frame?:ChartFrame}) {
  const [history,setHistory]=useState<History>();
  const request=useRef<AbortController|null>(null);
  const retryAfter=useRef(0);
  useEffect(()=>()=>request.current?.abort(),[]);
  const native=useNativeChart(id,frame,200);
  const current=(frame==='3m'?chart:native?.chart)?.bars??empty;
  const bars=useMemo(()=>history?.bars.length?mergeChartBars(history.bars,current):current,[history?.bars,current]);
  const before=history?history.nextBefore:current[0]?.openAt;
  const markers=[...(history?.signals??[]),...signals];

  async function loadEarlier() {
    if(before==null||request.current||Date.now()<retryAfter.current) return;
    const controller=new AbortController();
    request.current=controller;
    try{
      const page=await fetchChartArchive(id,before,controller.signal,frame,undefined,500,false);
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
  if(frame!=='3m'&&!bars.length) return <div className="chart chart-placeholder">
    {native?.unavailable?'История временно недоступна':native?.chart?'Свечей пока нет':'Загружаю свечи…'}
  </div>;
  return <MarketChart bars={bars} signals={markers} tickSize={native?.chart?.tickSize??chart?.tickSize}
    frame={frame} onEarlier={earlier} onZoomOut={history?undefined:earlier}/>;
}

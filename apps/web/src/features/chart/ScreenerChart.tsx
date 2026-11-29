import {useEffect,useMemo,useRef,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Chart,ChartOiPoint,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {RuleId} from '../../../../../packages/contracts/src/settings.ts';
import {DrawingChart} from './DrawingTools.tsx';
import type {SharedChartZoom} from './MarketChart.tsx';
import {fetchChartArchive,mergeChartBars,mergeChartOi} from './chart-data.ts';
import {useChartHistory} from './use-chart-history.ts';
import {ChartFeedNotice,useChartFallback,useFallbackBars} from './use-chart-fallback.tsx';
import {useOiArchive} from './use-oi-archive.ts';
import {recentChartDepth,recentChartFrames} from './recent-chart.ts';

const empty:Bar[]=[];
type History={bars:Bar[];oi:ChartOiPoint[];signals:Signal[];nextBefore:number|null};

export function ScreenerChart({id,chart,signals,hiddenRules,frame='3m',withOi=false,overview=false,showSignalMarkers=!overview,sharedZoom}:{
  id:string;chart?:Chart;signals?:Signal[];hiddenRules?:ReadonlySet<RuleId>;frame?:ChartFrame;withOi?:boolean;overview?:boolean;
  showSignalMarkers?:boolean;sharedZoom?:SharedChartZoom;
}) {
  const [history,setHistory]=useState<History>();
  const request=useRef<AbortController|null>(null);
  const retryAfter=useRef(0);
  useEffect(()=>()=>request.current?.abort(),[]);
  const fallback=useChartFallback(id,frame);
  const feedNotice=fallback.status?<ChartFeedNotice status={fallback.status} lastTradeAt={fallback.lastTradeAt}/>:undefined;
  const snapshot=chart?.bars??empty;
  const windowBars=overview?96:60;
  const needsHistory=frame!=='3m'||snapshot.length<windowBars;
  const depth=frame==='3m'?100:recentChartFrames.includes(frame)?recentChartDepth:200;
  const initial=useChartHistory(id,frame,depth,needsHistory&&(frame!=='3m'||chart!==undefined||overview),withOi,!fallback.degraded);
  const fetched=initial?.chart?.bars??empty;
  const current=useMemo(()=>frame==='3m'?mergeChartBars(fetched,snapshot):fetched,[frame,fetched,snapshot]);
  const archived=useMemo(()=>history?.bars.length?mergeChartBars(history.bars,current):current,[history?.bars,current]);
  const bars=useFallbackBars(archived,frame,fallback.bars,frame==='3m'?undefined:snapshot.at(-1),initial?.chart?.history?.asOf);
  const backfill=useOiArchive(id,frame,withOi?bars[0]?.openAt:undefined);
  const liveOi=chart?.instrumentId===id?chart.oi:undefined;
  const oi=useMemo(()=>withOi?mergeChartOi(backfill,
    mergeChartOi(mergeChartOi(history?.oi,initial?.chart?.oi),liveOi)):undefined,
    [withOi,backfill,history?.oi,initial?.chart?.oi,liveOi]);
  const before=history?history.nextBefore:current[0]?.openAt;
  const markers=showSignalMarkers?[...history?.signals??[],...initial?.chart?.signals??[],...signals??[]].filter(signal=>!hiddenRules?.has(signal.ruleId)):[];

  async function loadEarlier() {
    if(before==null||request.current||Date.now()<retryAfter.current) return;
    const controller=new AbortController();
    request.current=controller;
    try{
      const page=await fetchChartArchive(id,before,controller.signal,frame,undefined,500,withOi);
      if(controller.signal.aborted) return;
      if(page.history?.unavailable) {
        retryAfter.current=Date.now()+8000;
        return;
      }
      setHistory(prior=>({
        bars:mergeChartBars(page.bars,prior?.bars),
        oi:withOi?mergeChartOi(page.oi,prior?.oi):[],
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
  if(!fallback.bars?.size&&((needsHistory&&!initial?.chart&&!initial?.unavailable)||!current.length)) return <div className="chart chart-placeholder">
    {initial?.unavailable?'История временно недоступна':initial?.chart?'Свечей пока нет':'Загружаю свечи…'}
    {feedNotice}
  </div>;
  return <DrawingChart id={id} bars={bars} signals={markers} tickSize={initial?.chart?.tickSize??chart?.tickSize}
    frame={frame} windowBars={windowBars} onEarlier={earlier} onZoomOut={history?undefined:earlier}
    expanded={withOi} oi={oi} notice={feedNotice} sharedZoom={sharedZoom}/>;
}

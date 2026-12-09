import {useEffect,useMemo,useRef,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Chart,ChartOiPoint,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {RuleId} from '../../../../../packages/contracts/src/settings.ts';
import {DrawingChart} from './DrawingTools.tsx';
import type {SharedChartZoom} from './MarketChart.tsx';
import {chartArchiveDays,fetchChartArchive,mergeChartBars,mergeChartOi,mergeChartSnapshot,signalBars,needsChartHistory} from './chart-data.ts';
import {useChartHistory} from './use-chart-history.ts';
import {useChartFallback,useFallbackBars,useInstrumentQuote} from './use-chart-fallback.tsx';
import {useOiArchive} from './use-oi-archive.ts';

const empty:Bar[]=[];
type History={bars:Bar[];oi:ChartOiPoint[];signals:Signal[];nextBefore:number|null};

type ScreenerChartProps={
  id:string;chart?:Chart;signals?:Signal[];hiddenRules?:ReadonlySet<RuleId>;frame?:ChartFrame;withOi?:boolean;overview?:boolean;
  showSignalMarkers?:boolean;sharedZoom?:SharedChartZoom;at?:number;initialDepth:number;
  sharedQuote?:ReturnType<typeof useInstrumentQuote>;
};
export function ScreenerChart(props:ScreenerChartProps) {
  return <ScopedScreenerChart key={[props.id,props.frame,props.at,props.initialDepth].join('|')} {...props}/>;
}
function ScopedScreenerChart({id,chart,signals,hiddenRules,frame='3m',withOi=false,overview=false,showSignalMarkers=!overview,sharedZoom,at,initialDepth,sharedQuote}:ScreenerChartProps) {
  const [history,setHistory]=useState<History>();
  const request=useRef<AbortController|null>(null);
  const retryAfter=useRef(0);
  useEffect(()=>()=>request.current?.abort(),[]);
  const ownQuote=useInstrumentQuote(id,chart,at===undefined&&!sharedQuote);
  const quoteFeed=sharedQuote??ownQuote;
  const fallback=useChartFallback(id,frame,at===undefined,frame==='3m'&&quoteFeed.rest);
  const snapshot=chart?.bars??empty;
  const archiveDays=chartArchiveDays(frame,initialDepth);
  const needsHistory=at!==undefined||frame!=='3m'||needsChartHistory(snapshot,frame,initialDepth,Math.max(Date.now(),quoteFeed.quote?.at??0));
  const initial=useChartHistory(id,frame,initialDepth,needsHistory,withOi,!fallback.degraded,at,archiveDays);
  const fetched=initial?.chart?.bars??empty;
  const current=useMemo(()=>{
    if(at!==undefined)return signalBars(fetched,[],at,frame);
    return frame==='3m'?mergeChartSnapshot(initial?.chart,snapshot,frame):fetched;
  },[frame,fetched,snapshot,at,initial?.chart]);
  const archived=useMemo(()=>history?.bars.length?mergeChartBars(history.bars,current):current,[history?.bars,current]);
  const bars=useFallbackBars(archived,frame,fallback.bars,at===undefined?quoteFeed.quote:undefined,initial?.chart?.history?.asOf);
  const backfill=useOiArchive(id,frame,withOi?bars[0]?.openAt:undefined,at);
  const liveOi=at===undefined&&chart?.instrumentId===id?chart.oi:undefined;
  const oi=useMemo(()=>withOi?mergeChartOi(backfill,
    mergeChartOi(mergeChartOi(history?.oi,initial?.chart?.oi),liveOi)).filter(p=>at===undefined||p.time<=at):undefined,
    [withOi,backfill,history?.oi,initial?.chart?.oi,liveOi,at]);
  const before=history?history.nextBefore:current[0]?.openAt;
  const markers=showSignalMarkers?[...history?.signals??[],...initial?.chart?.signals??[],...signals??[]]
    .filter(signal=>!hiddenRules?.has(signal.ruleId)&&(at===undefined||signal.marketAt<=at)):[];

  async function loadEarlier() {
    if(before==null||request.current||Date.now()<retryAfter.current) return;
    const controller=new AbortController();
    request.current=controller;
    try{
      const page=await fetchChartArchive(id,before,controller.signal,frame,at,Math.min(250,Math.max(100,initialDepth)),withOi,archiveDays);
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
  const waitingForHistory=needsHistory&&!initial?.chart&&!initial?.unavailable;
  if(!fallback.bars?.size&&(waitingForHistory||!current.length)) return <div className="chart chart-placeholder">
    {initial?.unavailable?'История временно недоступна':initial?.chart?'Свечей пока нет':'Загружаю свечи…'}
  </div>;
  return <DrawingChart id={id} bars={bars} signals={markers} tickSize={initial?.chart?.tickSize??chart?.tickSize}
    historyUnavailable={initial?.unavailable}
    frame={frame} windowBars={initialDepth} fitInitialWindow eventAt={at}
    onEarlier={earlier} onZoomOut={history?undefined:earlier}
    expanded={withOi} oi={oi} sharedZoom={sharedZoom}/>;
}

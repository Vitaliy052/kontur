import {useEffect,useMemo,useRef,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Chart,ChartOiPoint,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {RuleId} from '../../../../../packages/contracts/src/settings.ts';
import {useLayout} from './Layouts.tsx';
import {frameLabels} from './Timeframes.tsx';
import {useFormationView} from '../formations/formation-overlay.ts';
import {DrawingChart} from './DrawingTools.tsx';
import type {SharedChartZoom} from './MarketChart.tsx';
import {chartArchiveDays,fetchChartArchive,mergeChartBars,mergeChartOi,mergeChartSnapshot,signalBars,needsChartHistory} from './chart-data.ts';
import {useChartVisibility,retryDelay} from './chart-loading.ts';
import {useChartHistory} from './use-chart-history.ts';
import {useChartFallback,useFallbackBars,useInstrumentQuote} from './use-chart-fallback.tsx';
import {useOiArchive} from './use-oi-archive.ts';
import {useChartLayers} from './use-chart-layers.ts';

const empty:Bar[]=[];
type History={bars:Bar[];oi:ChartOiPoint[];signals:Signal[];nextBefore:number|null;deferred?:boolean};

type ScreenerChartProps={
  id:string;chart?:Chart;signals?:Signal[];recent?:Signal[];hiddenRules?:ReadonlySet<RuleId>;frame?:ChartFrame;withOi?:boolean;overview?:boolean;
  showSignalMarkers?:boolean;sharedZoom?:SharedChartZoom;at?:number;initialDepth:number;
  onExpand?:()=>void;
  sharedQuote?:ReturnType<typeof useInstrumentQuote>;
};
export function ScreenerChart(props:ScreenerChartProps) {
  return <ScopedScreenerChart key={[props.id,props.frame,props.at,props.initialDepth].join('|')} {...props}/>;
}
function ScopedScreenerChart({id,chart,signals,recent,hiddenRules,frame='3m',withOi=false,overview=false,showSignalMarkers=!overview,sharedZoom,at,initialDepth,sharedQuote,onExpand}:ScreenerChartProps) {
  const {settings}=useLayout();
  const [openedAt]=useState(()=>performance.now());
  const [history,setHistory]=useState<History>();
  const request=useRef<AbortController|null>(null);
  const {visible,observe}=useChartVisibility();
  const failures=useRef(0);
  const retryAfter=useRef(0);
  useEffect(()=>()=>request.current?.abort(),[visible]);
  const ownQuote=useInstrumentQuote(id,chart,visible&&at===undefined&&!sharedQuote);
  const quoteFeed=sharedQuote??ownQuote;
  const fallback=useChartFallback(id,frame,visible&&at===undefined,frame==='3m'&&quoteFeed.rest);
  const snapshot=chart?.bars??empty;
  const archiveDays=chartArchiveDays(frame,initialDepth);
  const needsHistory=at!==undefined||frame!=='3m'||needsChartHistory(snapshot,frame,initialDepth,Math.max(Date.now(),quoteFeed.quote?.at??0));
  const initial=useChartHistory(id,frame,initialDepth,needsHistory,withOi,!fallback.degraded,at,archiveDays,visible);
  const fetched=initial?.chart?.bars??empty;
  const current=useMemo(()=>{
    if(at!==undefined)return signalBars(fetched,[],at,frame);
    return frame==='3m'?mergeChartSnapshot(initial?.chart,snapshot,frame):fetched;
  },[frame,fetched,snapshot,at,initial?.chart]);
  const archived=useMemo(()=>history?.bars.length?mergeChartBars(history.bars,current):current,[history?.bars,current]);
  const fallbackBars=useFallbackBars(archived,frame,fallback.bars,at===undefined?quoteFeed.quote:undefined,initial?.chart?.history?.asOf);
  const {bars,depth}=useFormationView(id,frame,fallbackBars);
  const deferred=initial?.chart?.deferred||history?.deferred;
  const layers=useChartLayers(id,frame,at,bars,withOi,!!(deferred&&visible&&(withOi||showSignalMarkers)));
  const liveOi=at===undefined&&chart?.instrumentId===id?chart.oi:undefined;
  const localOi=useMemo(()=>mergeChartOi(mergeChartOi(history?.oi,initial?.chart?.oi),mergeChartOi(layers.data?.oi,liveOi)),
    [history?.oi,initial?.chart?.oi,layers.data?.oi,liveOi]);
  const oiReady=deferred?layers.ready:!needsHistory||!!initial?.chart||initial?.unavailable;
  const backfill=useOiArchive(id,frame,visible&&withOi&&oiReady?bars[0]?.openAt:undefined,at,localOi);
  const oi=useMemo(()=>withOi?mergeChartOi(backfill,localOi).filter(p=>at===undefined||p.time<=at):undefined,
    [withOi,backfill,localOi,at]);
  const before=history?history.nextBefore:(depth?bars:current)[0]?.openAt;
  const markers=useMemo(()=>{
    if(!showSignalMarkers)return [];
    let overlay=signals;
    if(recent){
      const combined=[...chart?.signals??[],...recent.filter(item=>item.instrumentId===id)];
      overlay=[...new Map(combined.map(item=>[item.id,item])).values()];
    }
    return [...history?.signals??[],...initial?.chart?.signals??[],...layers.data?.signals??[],...overlay??[]]
      .filter(signal=>!hiddenRules?.has(signal.ruleId)&&(at===undefined||signal.marketAt<=at));
  },[showSignalMarkers,history?.signals,initial?.chart?.signals,layers.data?.signals,signals,recent,chart?.signals,id,hiddenRules,at]);

  async function loadEarlier() {
    if(!visible||before==null||request.current||Date.now()<retryAfter.current) return;
    const controller=new AbortController();
    request.current=controller;
    try{
      const page=await fetchChartArchive(id,before,controller.signal,frame,at,Math.min(250,Math.max(100,initialDepth)),withOi,archiveDays);
      if(controller.signal.aborted) return;
      if(page.history?.unavailable) {
        retryAfter.current=Date.now()+retryDelay(++failures.current);
        return;
      }
      failures.current=0;
      setHistory(prior=>({
        bars:mergeChartBars(page.bars,prior?.bars),
        oi:withOi?mergeChartOi(page.oi,prior?.oi):[],
        signals:[...page.signals,...prior?.signals??[]],
        nextBefore:page.history?.nextBefore??null,
        deferred:page.deferred,
      }));
    }catch{
      if(!controller.signal.aborted)retryAfter.current=Date.now()+retryDelay(++failures.current);
    }finally{
      request.current=null;
    }
  }

  const earlier=before==null?undefined:()=>void loadEarlier();
  // A couple of live patches are not yet a useful chart. A short confirmed
  // listing, however, must display even when it has fewer than 20 bars.
  const waitingForSnapshot=needsHistory&&!initial?.chart&&!initial?.unavailable&&current.length<Math.min(20,initialDepth);
  if(!depth&&!fallback.bars?.size&&(waitingForSnapshot||!current.length)) return <div ref={observe} role="status" className="chart chart-placeholder">
    {initial?.unavailable?<><span>История временно недоступна</span>{initial.status}</>:initial?.chart?'Свечей пока нет':initial?.status||'Загружаю свечи…'}
  </div>;
  return <DrawingChart onExpand={onExpand} watermark={onExpand&&settings.watermark?id.split(':')[2]+' · '+frameLabels[frame]:undefined}
    visibilityRef={observe} id={id} bars={bars} signals={markers} tickSize={initial?.chart?.tickSize??chart?.tickSize}
    openedAt={openedAt} historyUnavailable={initial?.unavailable} historyRefreshing={initial?.refreshing}
    frame={frame} windowBars={depth??initialDepth} fitInitialWindow eventAt={at}
    onEarlier={earlier} onZoomOut={history?undefined:earlier}
    expanded={withOi} oi={oi} sharedZoom={sharedZoom}/>;
}

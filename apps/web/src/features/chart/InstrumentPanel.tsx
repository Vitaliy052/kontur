import {CoinGlassLink} from './CoinGlassLink.tsx';
import {VatagaButton} from './Vataga.tsx';
import {FavoriteButton} from '../watchlist/Favorites.tsx';
import {exchangeName} from '../../../../../packages/contracts/src/exchanges.ts';
import {useVisibleEffect} from '../../visible-effect.ts';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {RuleId} from '../../../../../packages/contracts/src/settings.ts';
import {api} from '../../api.ts';
import {ruleLabels} from '../settings/Settings.tsx';
import {useFormationView} from '../formations/formation-overlay.ts';
import {DrawingChart} from './DrawingTools.tsx';
import {chartArchiveDays,fetchChartArchive,mergeChartBars,mergeChartOi,mergeChartSnapshot,signalBars} from './chart-data.ts';
import {Timeframes,frameLabels} from './Timeframes.tsx';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {frameMs} from '../../../../../packages/contracts/src/time.ts';
import {useChartVisibility,loadVisibleChart,retryDelay} from './chart-loading.ts';
import {useChartHistory} from './use-chart-history.ts';
import {useChartFallback,useFallbackBars,useInstrumentQuote} from './use-chart-fallback.tsx';
import {useOiArchive} from './use-oi-archive.ts';
import {useChartLayers} from './use-chart-layers.ts';
import {fetchRecentChart,readRecentChart} from './recent-chart.ts';
import {CardMetrics} from '../screener/CardMetrics.tsx';
import {CopyTicker} from '../../components/CopyTicker.tsx';

const noMarkers:Signal[]=[];
const gapTime=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const shortNumber=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});

import {Snapshot} from './Snapshot.tsx';
export function InstrumentPanel({id,onOpenExpanded,tradeAt,chart,signal,revision,onClose,initialFrame='3m',startLive=false,hiddenRules,showSignalMarkers=true,initialDepth}:{
  onOpenExpanded:(frame:ChartFrame,historical:boolean)=>void;tradeAt?:number;id:string;chart:Chart|undefined;signal?:Signal;revision:number;onClose:()=>void;initialFrame?:ChartFrame;startLive?:boolean;
  hiddenRules?:ReadonlySet<RuleId>;showSignalMarkers?:boolean;initialDepth:number;
}) {
  const {visible,observe}=useChartVisibility();
  const [status,setStatus]=useState('');
  const [frame,setFrame]=useState(initialFrame);
  const [context,setContext]=useState<Chart>();
  const [archive,setArchive]=useState<{scope:string;chart:Chart;extended?:boolean;bridge?:{before:number;until:number}}>();
  const [archiveReady,setArchiveReady]=useState(false);
  const [loadingHistory,setLoadingHistory]=useState(false);
  const [retry,setRetry]=useState<{before?:number;failures:number}>();
  const historyRequest=useRef<AbortController|null>(null);
  const [historical,setHistorical]=useState(Boolean(signal||tradeAt)&&!startLive);
  const [error,setError]=useState('');
  const [summary,setSummary]=useState<Record<string,unknown>|null>(null);
  const at=historical?(signal?.marketAt??tradeAt):undefined;
  const scope=id+'|'+frame+'|'+(at??'now')+'|'+initialDepth;
  const openedAt=useMemo(()=>performance.now(),[scope]);
  const loadedScope=useRef<string|undefined>(undefined);
  const activeScope=useRef(scope);
  activeScope.current=scope;
  const archiveDays=chartArchiveDays(frame,initialDepth);
  const warmed=readRecentChart(id,frame,at,true,300_000,initialDepth,archiveDays);
  const pages=archive?.scope===scope?archive.chart:warmed;
  const quoteFeed=useInstrumentQuote(id,chart,visible&&!historical);
  const fallback=useChartFallback(id,frame,visible&&!historical,frame==='3m'&&quoteFeed.rest);
  const native=useChartHistory(id,frame,initialDepth,!historical&&frame!=='3m'&&!!pages&&archiveReady&&loadedScope.current===scope,
    true,!fallback.degraded,undefined,archiveDays,visible,pages);
  useEffect(()=>{
    const refreshed=native?.chart;
    const first=refreshed?.bars[0]?.openAt,last=pages?.bars.at(-1)?.openAt;
    // Keep an explicitly paginated archive and its viewport. A separate
    // cursor fills the missing interval before continuing older pagination.
    if(refreshed&&!native?.unavailable&&first!==undefined&&last!==undefined&&first>last+frameMs(frame)) {
      setArchive(previous=>{
        if(previous?.scope!==scope||!previous.extended)return {scope,chart:refreshed};
        return {...previous,bridge:{before:first,until:previous.bridge?.until??last+frameMs(frame)},chart:{...refreshed,
          history:previous.chart.history,bars:mergeChartBars(previous.chart.bars,refreshed.bars),
          oi:mergeChartOi(previous.chart.oi,refreshed.oi),signals:[...previous.chart.signals,...refreshed.signals],
          gaps:[...(previous.chart.gaps??[]),...(refreshed.gaps??[])]}};
      });
    }
  },[native?.chart,native?.unavailable,pages,scope,frame]);
  const loadHistory=useCallback(async(before?:number)=>{
    if(!visible||historyRequest.current) return;
    const request=new AbortController();
    historyRequest.current=request;
    if(before!==undefined)setArchive(previous=>previous?.scope===scope?{...previous,extended:true}:previous);
    setLoadingHistory(true);
    setError('');
    try{
      const data=await loadVisibleChart(id,request.signal,setStatus,()=>before===undefined?
        fetchRecentChart(id,frame,at,true,request.signal,initialDepth,archiveDays):
        fetchChartArchive(id,before,request.signal,frame,at,250,true,archiveDays));
      if(request.signal.aborted||activeScope.current!==scope) return;
      setArchive(prev=>{
        if(before===undefined) return data.history?.unavailable&&prev?.scope===scope?prev:{scope,chart:data};
        if(prev?.scope!==scope) return {scope,chart:data};
        const previous=prev.chart;
        const fillsBridge=prev.bridge?.before===before;
        const cursor=data.history?.nextBefore??null;
        const bridge=fillsBridge&&!data.history?.unavailable
          ?cursor!=null&&cursor>prev.bridge!.until?{...prev.bridge!,before:cursor}:undefined:prev.bridge;
        // A pre-recovery request may still complete after a bridge was
        // created. Only its own cursor can advance; neither overwrites the other.
        const nextBefore=!fillsBridge&&before<=(previous.history?.nextBefore??-1)?cursor:previous.history?.nextBefore??null;
        return {scope,extended:true,bridge,chart:{...data,history:data.history&&{...data.history,nextBefore},
          bars:mergeChartBars(data.bars,previous.bars),signals:[...data.signals,...previous.signals],
          oi:mergeChartOi(data.oi,previous.oi),gaps:[...(data.gaps??[]),...(previous.gaps??[])]}};
      });
      if(data.history?.unavailable) {
        setRetry(prev=>({before,failures:(prev?.failures??0)+1}));
        setError('Биржа временно не отдала часть истории. Можно повторить запрос.');
      } else {
        setRetry(undefined);
        if(before===undefined) {loadedScope.current=scope;setArchiveReady(true);}
      }
    }catch(e){
      if(!request.signal.aborted&&activeScope.current===scope) {
        setRetry(prev=>({before,failures:(prev?.failures??0)+1}));
        setError((e as Error).message);
      }
    }finally{
      if(historyRequest.current===request) {
        historyRequest.current=null;
        if(!request.signal.aborted) setLoadingHistory(false);
      }
    }
  },[id,frame,at,scope,initialDepth,archiveDays,visible]);
  useEffect(()=>{
    const seed=readRecentChart(id,frame,at,true,300_000,initialDepth,archiveDays);
    if(seed) setArchive({scope,chart:seed});
    setArchiveReady(false);
    setRetry(undefined);
    loadedScope.current=undefined;
    setStatus('');
  },[id,frame,at,scope,initialDepth,archiveDays]);
  useVisibleEffect(()=>{
    if(!visible)setLoadingHistory(false);
    else if(loadedScope.current!==scope)void loadHistory();
    return ()=>{
      historyRequest.current?.abort();
      historyRequest.current=null;
    };
  },[loadHistory,scope,visible]);
  useVisibleEffect(()=>{
    if(!visible||!retry||retry.before!==undefined||loadingHistory)return;
    const timer=setTimeout(()=>void loadHistory(),retryDelay(retry.failures));
    return ()=>clearTimeout(timer);
  },[retry,visible,loadingHistory,loadHistory]);
  useEffect(()=>{
    if(!signal) return;
    let stopped=false;
    void api<{context:Chart['bars'];panels:Pick<Chart,'oi'|'liq'>;episode:Record<string,unknown>|null}>('signals/'+signal.id).then(data=>{
      if(stopped) return;
      setContext({instrumentId:id,bars:data.context,oi:data.panels.oi,liq:data.panels.liq,signals:[signal],status:'На момент события'});
      setSummary(data.episode);
    }).catch(e=>setError(e.message));
    return ()=>{stopped=true;};
  },[signal,id,revision]);

  const current=historical?context:frame==='3m'?chart:native?.chart;
  const liveBars=frame==='3m'?chart?.bars:native?.chart?.bars;
  const mergedBars=useMemo(()=>at===undefined?mergeChartSnapshot(pages,liveBars??[],frame):signalBars(pages?.bars??[],context?.bars??[],at,frame),
    [at,pages,liveBars,context?.bars,frame]);
  const asOf=Math.max(pages?.history?.asOf??0,native?.chart?.history?.asOf??0);
  const currentBars=useFallbackBars(mergedBars,frame,fallback.bars,quoteFeed.quote,asOf);
  const {item:formation,bars,depth}=useFormationView(id,frame,currentBars);
  const layers=useChartLayers(id,frame,at,bars,true,visible&&!!pages?.deferred);
  const liveOi=historical||frame==='3m'?undefined:chart?.oi;
  const localOi=useMemo(()=>mergeChartOi(mergeChartOi(pages?.oi,current?.oi),mergeChartOi(layers.data?.oi,liveOi)),
    [pages?.oi,current?.oi,layers.data?.oi,liveOi]);
  const backfill=useOiArchive(id,frame,visible&&pages&&(!pages.deferred||layers.ready)?bars[0]?.openAt:undefined,at,localOi);
  const oi=useMemo(()=>mergeChartOi(backfill,localOi).filter(point=>at===undefined||point.time<=at),[backfill,localOi,at]);
  const gaps=useMemo(()=>[...new Map([...(pages?.gaps??[]),...(current?.gaps??[]),...(layers.data?.gaps??[])].map(gap=>[gap.startAt+':'+gap.endAt,gap])).values()],[pages?.gaps,current?.gaps,layers.data?.gaps]);
  const cursor=pages?.history?.nextBefore;
  const nextBefore=(archive?.scope===scope?archive.bridge?.before:undefined)??
    (depth&&cursor!=null&&bars.length?Math.min(cursor,bars[0].openAt):cursor);
  const markers=useMemo(()=>{
    if(!showSignalMarkers)return noMarkers;
    if(historical)return signal?[signal]:noMarkers;
    return [...chart?.signals??[],...current?.signals??[],...pages?.signals??[],...layers.data?.signals??[]]
      .filter(item=>!hiddenRules?.has(item.ruleId));
  },[showSignalMarkers,historical,signal,chart?.signals,current?.signals,pages?.signals,layers.data?.signals,hiddenRules]);
  const earlier=nextBefore==null||retry?undefined:()=>void loadHistory(nextBefore);
  const ready=!!depth||!!pages||mergedBars.length>0;
  const ticker=id.split(':')[2];
  const description=signal?.evidence;
  return <aside className="inspector" aria-label="График инструмента">
    <div className="inspector-head"><div><h2 aria-label={ticker}><CopyTicker symbol={ticker}/></h2><span>{exchangeName(id)} · {frameLabels[frame]} · МСК
      {formation&&('line' in formation?(depth?' · Наклонная':' · Наклонная видна на 1м'):(depth?' · Тренд':' · Тренд виден на 3м'))}</span></div>
      <FavoriteButton id={id}/>
      <Snapshot title={ticker+' · '+frameLabels[frame]}/>
      <button onClick={()=>onOpenExpanded(frame,historical)}>Мульти-ТФ</button>
      <VatagaButton id={id}/>
      <CoinGlassLink id={id}/>
      <button onClick={onClose}>Закрыть</button></div>
    <div className="instrument-metrics-row"><CardMetrics id={id} placement="header"/></div>
    {signal&&<div className="inspector-signal"><strong>{ruleLabels[signal.ruleId]}</strong><span>Сигнал {gapTime.format(signal.marketAt)} МСК · Версия {signal.settingsVersion} · За 24 ч {signal.count24h}</span>
      {signal.previousAt!==null&&<time>Предыдущий сигнал {new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'}).format(signal.previousAt)}</time>}
      {description&&<dl>{Object.entries(description).filter(([key])=>['turnover','base','multiple','percent','deltaUsdt','long','short','total','price','reference','oiPercent','rangePercent'].includes(key))
        .map(([key,v])=><div key={key}><dt>{({turnover:'Оборот, USDT',base:'Фон, USDT',multiple:'Оборот к фону',percent:'Изменение, %',
          deltaUsdt:'Прирост, USDT',long:'Лонги, USDT',short:'Шорты, USDT',total:'Сумма, USDT',price:'Цена',reference:'Опорное значение',
          oiPercent:'Доля или изменение OI, %',rangePercent:'Размах, %'} as Record<string,string>)[key]}</dt>
          <dd>{v===null?'—':['price','reference'].includes(key)?String(v):shortNumber.format(Number(v))}</dd></div>)}</dl>}
      {summary&&<p>Пик {String(summary.peak)} · {summary.closedAt===null?'Эпизод открыт':summary.reason==='pullback'?'Закрыт по откату':'Закрыт по времени'}</p>}
    </div>}
    <div className="inspector-actions">
      <Timeframes value={frame} label="Таймфрейм раскрытого графика" onChange={setFrame}/>
    </div>
    {(signal||tradeAt||retry)&&<div className="inspector-actions">
      {(signal||tradeAt)&&<><button aria-pressed={historical} onClick={()=>setHistorical(true)}>На момент события</button><button aria-pressed={!historical} onClick={()=>setHistorical(false)}>Сейчас</button></>}
      {retry&&<button disabled={loadingHistory} onClick={()=>void loadHistory(retry.before)}>
        {loadingHistory?'Загрузка…':'Повторить загрузку'}</button>}
    </div>}
    {(ready||fallback.bars?.size)&&bars.length>0?<DrawingChart visibilityRef={observe} key={scope} id={id} bars={bars} signals={markers}
      expanded openedAt={openedAt} historyUnavailable={native?.unavailable||pages?.history?.unavailable||!!retry}
      historyRefreshing={loadedScope.current!==scope||native?.refreshing}
      tickSize={chart?.tickSize??pages?.tickSize??native?.chart?.tickSize}
      frame={frame} eventAt={at} windowBars={depth??initialDepth} windowRevision={pages&&(warmed||archiveReady)?1:0}
      fitInitialWindow onEarlier={earlier} onZoomOut={earlier}
      oi={oi}/>:<div ref={observe} className="chart expanded chart-placeholder" role="status">
      {retry?(loadingHistory?'Повторяю запрос…':'История временно недоступна. Повторю через '+retryDelay(retry.failures)/1000+' с'):ready?'Свечей пока нет':status||'Загружаю свечи…'}
    </div>}
    {layers.failed&&pages?.deferred&&<p role="status" className="subtle">Не удалось обновить метки и данные панелей. Повторю автоматически.</p>}
    <div className="panel-legend"><span>Объём · USDT</span><span>{oi.length?'OI · последний замер свечи':
      layers.failed?'OI · временно недоступен':pages?.deferred&&!layers.ready?'OI · загружаю…':'OI · нет замеров'}</span></div>
    {gaps.length ? <details className="chart-help"><summary>Пробелы в данных · {gaps.length}</summary>
      <ul>{gaps.map(gap=><li key={gap.startAt+':'+gap.endAt}>
        {gapTime.format(gap.startAt)}–{gapTime.format(gap.endAt)} МСК · {gap.reason}
      </li>)}</ul>
    </details>:null}
    {error&&<p role="alert" className="error">{error}</p>}
  </aside>;
}

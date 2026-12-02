import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {RuleId} from '../../../../../packages/contracts/src/settings.ts';
import {api} from '../../api.ts';
import {ruleLabels} from '../settings/Settings.tsx';
import {DrawingChart} from './DrawingTools.tsx';
import {fetchChartArchive,mergeChartBars,mergeChartOi,signalBars,watchlistArchiveDays} from './chart-data.ts';
import {Timeframes,frameLabels} from './Timeframes.tsx';
import {frameMs} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {useChartHistory} from './use-chart-history.ts';
import {ChartFeedNotice,useChartFallback,useFallbackBars} from './use-chart-fallback.tsx';
import {useOiArchive} from './use-oi-archive.ts';
import {fetchRecentChart,readRecentChart,recentChartDepth,recentChartFrames,usePreloadCharts} from './recent-chart.ts';
import {CardMetrics} from '../screener/CardMetrics.tsx';

const gapTime=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const shortNumber=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});

export function InstrumentPanel({id,chart,signal,revision,onClose,initialFrame='3m',startLive=false,hiddenRules,showSignalMarkers=true,initialDepth}:{
  id:string;chart:Chart|undefined;signal?:Signal;revision:number;onClose:()=>void;initialFrame?:ChartFrame;startLive?:boolean;
  hiddenRules?:ReadonlySet<RuleId>;showSignalMarkers?:boolean;initialDepth?:number;
}) {
  const [frame,setFrame]=useState(initialFrame);
  const [context,setContext]=useState<Chart>();
  const [archive,setArchive]=useState<{scope:string;chart:Chart}>();
  const [archiveReady,setArchiveReady]=useState(false);
  const [loadingHistory,setLoadingHistory]=useState(false);
  const [retry,setRetry]=useState<{before?:number}>();
  const historyRequest=useRef<AbortController|null>(null);
  const [historical,setHistorical]=useState(Boolean(signal)&&!startLive);
  const [error,setError]=useState('');
  const [summary,setSummary]=useState<Record<string,unknown>|null>(null);
  const [focus,setFocus]=useState(0);
  const at=historical?signal?.marketAt:undefined;
  const scope=frame+'|'+(at??'now');
  const activeScope=useRef(scope);
  activeScope.current=scope;
  const fastFrame=recentChartFrames.includes(frame)&&(initialDepth??0)<=recentChartDepth;
  const warmed=fastFrame?readRecentChart(id,frame,at):undefined;
  const pages=archive?.scope===scope?archive.chart:warmed;
  const fallback=useChartFallback(id,frame,!historical);
  const feedNotice=fallback.status?<ChartFeedNotice status={fallback.status} lastTradeAt={fallback.lastTradeAt}/>:undefined;
  const native=useChartHistory(id,frame,3,!historical&&frame!=='3m'&&!!pages,true,!fallback.degraded);
  const windowBars=initialDepth??Math.max(60,Math.min(fastFrame?recentChartDepth:Infinity,Math.ceil(86_400_000/frameMs(frame))));
  const archiveDays=watchlistArchiveDays(frame,initialDepth);
  const loadHistory=useCallback(async(before?:number)=>{
    if(historyRequest.current) return;
    const request=new AbortController();
    historyRequest.current=request;
    setLoadingHistory(true);
    setError('');
    try{
      const data=before===undefined&&fastFrame?await fetchRecentChart(id,frame,at):
        await fetchChartArchive(id,before,request.signal,frame,at,before===undefined?initialDepth:undefined,true,archiveDays);
      if(request.signal.aborted||activeScope.current!==scope) return;
      setArchive(prev=>{
        if(before===undefined) return data.history?.unavailable&&prev?.scope===scope?prev:{scope,chart:data};
        if(prev?.scope!==scope) return {scope,chart:data};
        const previous=prev.chart;
        return {scope,chart:{...data,bars:mergeChartBars(data.bars,previous.bars),signals:[...data.signals,...previous.signals],
          oi:mergeChartOi(data.oi,previous.oi),gaps:[...(data.gaps??[]),...(previous.gaps??[])]}};
      });
      if(data.history?.unavailable) {
        setRetry({before});
        setError('Биржа временно не отдала часть истории. Можно повторить запрос.');
      } else {
        setRetry(undefined);
        if(before===undefined) setArchiveReady(true);
      }
    }catch(e){
      if(!request.signal.aborted&&activeScope.current===scope) {
        setRetry({before});
        setError((e as Error).message);
      }
    }finally{
      if(historyRequest.current===request) {
        historyRequest.current=null;
        if(!request.signal.aborted) setLoadingHistory(false);
      }
    }
  },[id,frame,at,scope,fastFrame,initialDepth,archiveDays]);
  useEffect(()=>{
    const seed=fastFrame?readRecentChart(id,frame,at):undefined;
    if(seed) setArchive({scope,chart:seed});
    setArchiveReady(Boolean(seed));
    setRetry(undefined);
    void loadHistory();
    return ()=>{
      historyRequest.current?.abort();
      historyRequest.current=null;
    };
  },[loadHistory,id,frame,at,scope,fastFrame]);
  usePreloadCharts(archiveReady&&archive?.scope===scope&&(initialDepth??0)<=recentChartDepth?id:undefined,frame,at);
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
  const mergedBars=useMemo(()=>at===undefined?mergeChartBars(pages?.bars,liveBars):signalBars(pages?.bars??[],context?.bars??[],at,frame),
    [at,pages?.bars,liveBars,context?.bars,frame]);
  const asOf=Math.max(pages?.history?.asOf??0,native?.chart?.history?.asOf??0);
  const bars=useFallbackBars(mergedBars,frame,fallback.bars,at===undefined&&frame!=='3m'?chart?.bars.at(-1):undefined,asOf);
  const backfill=useOiArchive(id,frame,bars[0]?.openAt,at);
  const liveOi=historical||frame==='3m'?undefined:chart?.oi;
  const oi=useMemo(()=>mergeChartOi(backfill,mergeChartOi(mergeChartOi(pages?.oi,current?.oi),liveOi))
    .filter(point=>at===undefined||point.time<=at),[backfill,pages?.oi,current?.oi,liveOi,at]);
  const gaps=[...new Map([...(pages?.gaps??[]),...(current?.gaps??[])].map(gap=>[gap.startAt+':'+gap.endAt,gap])).values()];
  const nextBefore=pages?.history?.nextBefore;
  const markers=historical?(signal?[signal]:[]):[...chart?.signals??[],...current?.signals??[],...pages?.signals??[]]
    .filter(item=>!hiddenRules?.has(item.ruleId));
  const earlier=nextBefore==null||retry?undefined:()=>void loadHistory(nextBefore);
  const ready=frame==='3m'?bars.length>=30||!!pages:!!pages&&(!pages.history?.unavailable||pages.bars.length>=30);
  const ticker=id.split(':')[2];
  const description=signal?.evidence;
  return <aside className="inspector" aria-label="График инструмента">
    <div className="inspector-head"><div><h2>{ticker}</h2><span>{id.startsWith('binance:')?'Binance':'Bybit'} · {frameLabels[frame]} · МСК</span></div>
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
    <div className="inspector-actions">
      {signal&&<><button aria-pressed={historical} onClick={()=>setHistorical(true)}>На момент события</button><button aria-pressed={!historical} onClick={()=>setHistorical(false)}>Сейчас</button></>}
      <button disabled={loadingHistory||(!earlier&&!retry)} onClick={()=>retry?void loadHistory(retry.before):earlier?.()}>
        {loadingHistory?'Загрузка…':retry?'Повторить загрузку':earlier?'Ранее':'Начало доступной истории'}</button>
      <button onClick={()=>{setHistorical(false);setFocus(x=>x+1);}}>К текущей свече</button>
    </div>
    {(ready||fallback.bars?.size)&&bars.length>0?<DrawingChart key={scope} id={id} bars={bars} signals={showSignalMarkers?markers:[]}
      focus={focus} expanded tickSize={chart?.tickSize??pages?.tickSize??native?.chart?.tickSize}
      frame={frame} eventAt={at} windowBars={windowBars} windowRevision={pages&&(warmed||archiveReady)?1:0}
      fitInitialWindow={initialDepth!==undefined} onEarlier={earlier}
      oi={oi} notice={feedNotice}/>:<div className="chart expanded chart-placeholder" role="status">
      {retry?'История временно недоступна':ready?'Свечей пока нет':'Загружаю свечи…'}
      {feedNotice}
    </div>}
    <div className="panel-legend"><span>Объём · USDT</span><span>{oi.length?'OI · последний замер свечи':'OI · нет замеров'}</span></div>
    {gaps.length ? <details className="chart-help"><summary>Пробелы в данных · {gaps.length}</summary>
      <ul>{gaps.map(gap=><li key={gap.startAt+':'+gap.endAt}>
        {gapTime.format(gap.startAt)}–{gapTime.format(gap.endAt)} МСК · {gap.reason}
      </li>)}</ul>
    </details>:null}
    {error&&<p role="alert" className="error">{error}</p>}
  </aside>;
}

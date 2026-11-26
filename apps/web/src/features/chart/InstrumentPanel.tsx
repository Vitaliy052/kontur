import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import {api,mutation} from '../../api.ts';
import {ruleLabels} from '../settings/Settings.tsx';
import {MarketChart} from './MarketChart.tsx';
import type {Coordinate,Drawing} from './annotations.ts';
import {fetchChartArchive,mergeChartBars,signalBars} from './chart-data.ts';
import {Timeframes,frameLabels} from './Timeframes.tsx';
import {frameMs} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {useNativeChart} from './use-native-chart.ts';

const gapTime=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const shortNumber=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
function mergePoints<T extends {time:number}>(older:T[]=[],current:T[]=[]) {
  return [...new Map([...older,...current].map(point=>[point.time,point])).values()].sort((a,b)=>a.time-b.time);
}

export function InstrumentPanel({id,chart,signal,revision,csrf,onClose,initialFrame='3m'}:{
  id:string;chart:Chart|undefined;signal?:Signal;revision:number;csrf:string;onClose:()=>void;initialFrame?:ChartFrame;
}) {
  const [frame,setFrame]=useState(initialFrame);
  const [drawings,setDrawings]=useState<Drawing[]>([]);
  const [mode,setMode]=useState<'level'|'trend'|null>(null);
  const [pending,setPending]=useState<Coordinate|null>(null);
  const [price,setPrice]=useState('');
  const [context,setContext]=useState<Chart>();
  const [archive,setArchive]=useState<{scope:string;chart:Chart}>();
  const [archiveReady,setArchiveReady]=useState(false);
  const [loadingHistory,setLoadingHistory]=useState(false);
  const [retry,setRetry]=useState<{before?:number}>();
  const historyRequest=useRef<AbortController|null>(null);
  const [historical,setHistorical]=useState(Boolean(signal));
  const [error,setError]=useState('');
  const [summary,setSummary]=useState<Record<string,unknown>|null>(null);
  const [focus,setFocus]=useState(0);
  const at=historical?signal?.marketAt:undefined;
  const scope=frame+'|'+(at??'now');
  const activeScope=useRef(scope);
  activeScope.current=scope;
  const native=useNativeChart(id,frame,3,!historical,true);
  const windowBars=Math.max(60,Math.ceil(86_400_000/frameMs(frame)));
  const loadHistory=useCallback(async(before?:number)=>{
    if(historyRequest.current) return;
    const request=new AbortController();
    historyRequest.current=request;
    setLoadingHistory(true);
    setError('');
    try{
      const data=await fetchChartArchive(id,before,request.signal,frame,at,before===undefined&&frame==='1m'?1440:500);
      if(request.signal.aborted||activeScope.current!==scope) return;
      setArchive(prev=>{
        if(prev?.scope!==scope||before===undefined) return {scope,chart:data};
        const previous=prev.chart;
        return {scope,chart:{...data,bars:mergeChartBars(data.bars,previous.bars),signals:[...data.signals,...previous.signals],
          oi:mergePoints(data.oi,previous.oi),liq:mergePoints(data.liq,previous.liq),gaps:[...(data.gaps??[]),...(previous.gaps??[])]}};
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
  },[id,frame,at,scope]);
  useEffect(()=>{
    setArchiveReady(false);
    setRetry(undefined);
    void loadHistory();
    return ()=>{
      historyRequest.current?.abort();
      historyRequest.current=null;
    };
  },[loadHistory]);
  useEffect(()=>{
    let stopped=false;
    void api<Drawing[]>('drawings?instrumentId='+encodeURIComponent(id)).then(data=>{if(!stopped)setDrawings(data);}).catch(e=>setError(e.message));
    return ()=>{stopped=true;};
  },[id]);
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
  const pages=archive?.scope===scope?archive.chart:undefined;
  const liveBars=frame==='3m'?chart?.bars:native?.chart?.bars;
  const bars=useMemo(()=>at===undefined?mergeChartBars(pages?.bars,liveBars):signalBars(pages?.bars??[],context?.bars??[],at,frame),
    [at,pages?.bars,liveBars,context?.bars,frame]);
  const oi=useMemo(()=>mergePoints(pages?.oi,current?.oi).filter(point=>at===undefined||point.time<=at),[pages?.oi,current?.oi,at]);
  const liq=useMemo(()=>mergePoints(pages?.liq,current?.liq).filter(point=>at===undefined||point.time<=at),[pages?.liq,current?.liq,at]);
  const gaps=[...new Map([...(pages?.gaps??[]),...(current?.gaps??[])].map(gap=>[gap.startAt+':'+gap.endAt,gap])).values()];
  const nextBefore=pages?.history?.nextBefore;
  const earlier=nextBefore==null||retry?undefined:()=>void loadHistory(nextBefore);
  async function add(value:Drawing['value']) {
    try{
      const saved=await api<Drawing>('drawings',mutation(csrf,'POST',{instrumentId:id,value}));
      setDrawings(ds=>[...ds,saved]);setMode(null);setPending(null);setPrice('');
    }catch(e){setError((e as Error).message);}
  }
  async function remove(d:Drawing) {
    try{
      await api('drawings/'+d.id,mutation(csrf,'DELETE',{expectedVersion:d.version}));
      setDrawings(ds=>ds.filter(x=>x.id!==d.id));
    }catch(e){setError((e as Error).message);}
  }
  const ticker=id.split(':')[2];
  const description=signal?.evidence;
  return <aside className="inspector" aria-label="График инструмента">
    <div className="inspector-head"><div><h2>{ticker}</h2><span>{id.startsWith('binance:')?'Binance':'Bybit'} · {frameLabels[frame]} · МСК</span></div>
      <button onClick={onClose}>Закрыть</button></div>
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
      <Timeframes value={frame} label="Таймфрейм раскрытого графика" onChange={next=>{setFrame(next);setPending(null);}}/>
    </div>
    <div className="inspector-actions">
      {signal&&<><button aria-pressed={historical} onClick={()=>setHistorical(true)}>На момент события</button><button aria-pressed={!historical} onClick={()=>setHistorical(false)}>Сейчас</button></>}
      <button disabled={loadingHistory||(!earlier&&!retry)} onClick={()=>retry?void loadHistory(retry.before):earlier?.()}>
        {loadingHistory?'Загрузка…':retry?'Повторить загрузку':earlier?'Ранее':'Начало доступной истории'}</button>
      <button onClick={()=>{setHistorical(false);setFocus(x=>x+1);}}>К текущей свече</button>
      <button aria-pressed={mode==='level'} onClick={()=>{setMode(mode==='level'?null:'level');setPending(null);}}>Уровень</button>
      <button aria-pressed={mode==='trend'} onClick={()=>{setMode(mode==='trend'?null:'trend');setPending(null);}}>Трендовая линия</button>
    </div>
    {mode==='level'&&<form className="inspector-actions" onSubmit={e=>{e.preventDefault();void add({kind:'level',price});}}>
      <label>Цена уровня <input aria-label="Цена уровня" required value={price} onChange={e=>setPrice(e.target.value)} inputMode="decimal"/></label>
      <button type="submit">Сохранить уровень</button><span>Или выбери цену на графике</span>
    </form>}
    {mode==='trend'&&<p className="chart-help">{pending?'Выбери вторую точку линии':'Выбери первую точку на графике'}</p>}
    <MarketChart key={scope} bars={bars} signals={historical?(signal?[signal]:[]):[...chart?.signals??[],...current?.signals??[],...pages?.signals??[]]}
      drawings={drawings} focus={focus} expanded tickSize={chart?.tickSize??pages?.tickSize??native?.chart?.tickSize}
      frame={frame} eventAt={at} windowBars={windowBars} windowRevision={pages&&archiveReady?1:0} onEarlier={earlier}
      oi={oi} liq={liq}
      onPoint={mode?(coord=>{
        if(mode==='level') void add({kind:'level',price:coord.price});
        else if(!pending) setPending(coord);
        else if(pending.time!==coord.time) void add({kind:'trend',from:pending,to:coord});
      }):undefined}/>
    <div className="panel-legend"><span>Объём · USDT</span><span>OI · {oi.length?'последний замер свечи':'нет замеров'}</span>
      <span>Ликвидации · USDT {id.startsWith('binance:')?'· крупнейший снимок за секунду':'· цена банкротства'}</span></div>
    {gaps.length ? <details className="chart-help"><summary>Пробелы в данных · {gaps.length}</summary>
      <ul>{gaps.map(gap=><li key={gap.startAt+':'+gap.endAt}>
        {gapTime.format(gap.startAt)}–{gapTime.format(gap.endAt)} МСК · {gap.reason}
      </li>)}</ul>
    </details>:null}
    {drawings.length>0&&<div className="drawings">{drawings.map(draw=><button key={draw.id} onClick={()=>void remove(draw)} title="Удалить с графика">
      {draw.value.kind==='level'?'Уровень '+draw.value.price:'Линия '+draw.value.from.price+' → '+draw.value.to.price} <span aria-hidden="true">×</span></button>)}</div>}
    {error&&<p role="alert" className="error">{error}</p>}
  </aside>;
}

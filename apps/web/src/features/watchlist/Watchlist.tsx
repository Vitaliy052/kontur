import {useEffect,useMemo,useRef,useState} from 'react';
import type {Exchange,WatchlistRow} from '../../../../../packages/contracts/src/market.ts';
import {normalizeSymbolQuery} from '../../../../../packages/contracts/src/symbols.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {api} from '../../api.ts';
import {ScreenerChart} from '../chart/ScreenerChart.tsx';
import {frameLabels} from '../chart/Timeframes.tsx';
import {CardMetrics} from '../screener/CardMetrics.tsx';
import './watchlist.css';

const frames=['1m','5m','15m','4h'] as const;
const columns=[
  ['symbol','Монета','Сортировать по тикеру'],
  ['priceChange24h','Изм. 24 ч','Изменение цены за 24 часа'],
  ['trades24h','Сделки','Количество сделок за 24 часа'],
  ['volatility24h','Волат.','Диапазон за 24 часа относительно дневного минимума'],
  ['natr5m','NATR','NATR по 5-минутным свечам, период 14'],
] as const;
type Column='favorites'|(typeof columns)[number][0];
const metrics=['priceChange24h','turnover24h','trades24h','volatility24h','natr5m'] as const;
const filterLabels={priceChange24h:'Изменение от, %',turnover24h:'Объём 24 ч от, USDT',trades24h:'Сделок от',volatility24h:'Волатильность от, %',natr5m:'NATR от, %'};
const rowLimit=60;
const empty:WatchlistRow[]=[];
const decimal=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const signed=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const compact=new Intl.NumberFormat('ru-RU',{notation:'compact',maximumFractionDigits:1});
function readFavorites():string[] {
  try{
    const saved:unknown=JSON.parse(localStorage.getItem('kontur.watch.favorites')??'[]');
    return Array.isArray(saved)?saved.filter((value):value is string=>typeof value==='string'):[];
  }catch{return [];}
}
const percent=(value:number|null)=>value===null?'—':decimal.format(value)+'%';

function Flag() {
  return <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
    <path className="watch-flag-banner" d="M4 2.5h8.5l-2 3 2 3H4" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round"/>
    <path d="M4 2.5V14" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round"/>
  </svg>;
}

export function Watchlist({selected,onSelect,chart,onOpen}:{
  selected:string;onSelect:(id:string)=>void;chart?:Chart;onOpen:(id:string,frame:ChartFrame)=>void;
}) {
  const [exchange,setExchange]=useState<Exchange>(()=>selected.startsWith('bybit:')?'bybit':'binance');
  const [snapshot,setSnapshot]=useState<{exchange:Exchange;rows:WatchlistRow[]}>();
  const [query,setQuery]=useState('');
  const [favorites,setFavorites]=useState(readFavorites);
  const marked=useMemo(()=>new Set(favorites),[favorites]);
  const [onlyFavorites,setOnlyFavorites]=useState(false);
  const [sort,setSort]=useState({column:'trades24h' as Column,asc:false});
  const [minimum,setMinimum]=useState<Partial<Record<(typeof metrics)[number],string>>>({});
  const [error,setError]=useState('');
  const [copyStatus,setCopyStatus]=useState<{id:string;message:string}>();
  const priority=useRef<string[]>([]);
  const list=useRef<HTMLDivElement>(null);
  const [offset,setOffset]=useState(0);
  const rows=snapshot?.exchange===exchange?snapshot.rows:empty;
  const current=rows.find(row=>row.id===selected);
  const candidates=useMemo(()=>rows.filter(row=>row.symbol.includes(query)&&(!onlyFavorites||marked.has(row.id))&&
    metrics.every(key=>key==='natr5m'||!minimum[key]||row[key]!=null&&Number(row[key])>=Number(minimum[key]))),
  [rows,query,onlyFavorites,marked,minimum]);
  const visible=useMemo(()=>{
    const matches=candidates.filter(row=>!minimum.natr5m||row.natr5m!==null&&row.natr5m>=Number(minimum.natr5m));
    const direction=sort.asc?1:-1;
    const column=sort.column;
    return matches.sort((a,b)=>{
      if(column==='favorites') return Number(marked.has(b.id))-Number(marked.has(a.id))||a.symbol.localeCompare(b.symbol);
      const x=a[column],y=b[column];
      if(x===null||y===null) return x===y?0:x===null?1:-1;
      return direction*(typeof x==='number'&&typeof y==='number'?x-y:String(x).localeCompare(String(y)));
    }).slice(0,rowLimit);
  },[candidates,sort,minimum.natr5m,marked]);
  const uncalculated=minimum.natr5m?candidates.filter(row=>row.natr5m===null).slice(0,5):[];
  priority.current=[...new Set([selected,...visible.slice(offset,offset+16).map(row=>row.id),...uncalculated.map(row=>row.id)]
    .filter(Boolean))].slice(0,18);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load() {
      try{
        const params=new URLSearchParams({exchange,priority:priority.current.join(',')});
        const rows=await api<WatchlistRow[]>('watchlist?'+params,{signal:controller.signal});
        if(!controller.signal.aborted) {setSnapshot({exchange,rows});setError('');}
      }catch(error){
        if(!controller.signal.aborted) setError((error as Error).message);
      }finally{
        if(!controller.signal.aborted) timer=setTimeout(()=>void load(),6000);
      }
    }
    void load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[exchange]);
  useEffect(()=>{
    if(!current&&visible.length) onSelect(visible[0].id);
  },[current,visible,onSelect]);
  useEffect(()=>{
    if(!copyStatus) return;
    const timer=setTimeout(()=>setCopyStatus(undefined),2000);
    return ()=>clearTimeout(timer);
  },[copyStatus]);
  async function copyTicker(row:WatchlistRow) {
    try {
      await navigator.clipboard.writeText(row.symbol);
      setCopyStatus({id:row.id,message:'Скопировано'});
    } catch {
      setCopyStatus({id:row.id,message:'Не удалось скопировать'});
    }
  }
  function scrollTop() {
    if(list.current) list.current.scrollTop=0;
    setOffset(0);
  }
  function toggleFavorite(id:string) {
    const next=favorites.includes(id)?favorites.filter(value=>value!==id):[...favorites,id];
    setFavorites(next);
    localStorage.setItem('kontur.watch.favorites',JSON.stringify(next));
  }
  return <section className="watchlist" aria-label="Список наблюдения">
    <div className="watch-main">
      <div className="watch-heading">
        <h1>{current?<button className="ticker watch-copy-ticker" type="button" title="Копировать тикер"
          onClick={()=>void copyTicker(current)}>{current.symbol}<span aria-hidden="true">⧉</span></button>:'Список наблюдения'}</h1>
        {current&&<span className="exchange">{current.exchange==='binance'?'Binance':'Bybit'}</span>}
        <span className="watch-copy-status" role="status">{copyStatus&&copyStatus.id===current?.id?copyStatus.message:''}</span>
      </div>
      {current?<div className="watch-plots">{frames.map(frame=><section className="watch-plot" key={current.id+'|'+frame} aria-label={frameLabels[frame]}>
        <header>
          <h2>{frameLabels[frame]}</h2>
          {frame==='1m'&&<CardMetrics id={current.id} placement="header"/>}
          <button title="Развернуть график" aria-label={'Развернуть '+frameLabels[frame]}
            onClick={()=>onOpen(current.id,frame)}>↗</button>
        </header>
        <ScreenerChart id={current.id} chart={chart} frame={frame} withOi showSignalMarkers={false}/>
        <footer>Открытый интерес</footer>
      </section>)}</div>:<div className="watch-placeholder">{snapshot?.exchange===exchange?'Выбери инструмент в списке':'Загружаю инструменты…'}</div>}
    </div>
    <aside className="watch-sidebar">
      <header><h2>Список наблюдения</h2>
        <select aria-label="Биржа списка наблюдения" value={exchange} onChange={e=>{
          setExchange(e.target.value as Exchange);scrollTop();
        }}><option value="binance">Binance</option><option value="bybit">Bybit</option></select>
      </header>
      <div className="watch-filters">
        <input aria-label="Поиск монеты" placeholder="Поиск монеты" value={query} onChange={e=>{
          setQuery(normalizeSymbolQuery(e.target.value));scrollTop();
        }}/>
        <button aria-pressed={onlyFavorites} onClick={()=>{setOnlyFavorites(!onlyFavorites);scrollTop();}}>Избранное</button>
      </div>
      <details className="watch-thresholds">
        <summary>Фильтры по показателям</summary>
        <div>{metrics.map(key=><label key={key}>{filterLabels[key]}
          <input type="number" step="any" value={minimum[key]??''} onChange={e=>{
            setMinimum(prev=>({...prev,[key]:e.target.value}));scrollTop();
          }}/></label>)}</div>
      </details>
      {error&&<p className="error watch-error" role="alert">{error}</p>}
      <div className="watch-table-scroll" ref={list} onScroll={event=>setOffset(Math.floor(event.currentTarget.scrollTop/34))}>
        <table className="watch-table">
          <thead><tr><th className="watch-flag-cell" aria-sort={sort.column==='favorites'?'descending':'none'}>
            <button className="watch-flag" aria-label="Сначала отмеченные монеты" title="Сначала отмеченные монеты"
              onClick={()=>{setSort({column:'favorites',asc:false});scrollTop();}}><Flag/></button>
          </th>{columns.map(([id,label,title])=><th key={id}
            aria-sort={sort.column===id?(sort.asc?'ascending':'descending'):'none'}>
            <button title={title} onClick={()=>{
              setSort({column:id,asc:sort.column===id?!sort.asc:id==='symbol'});scrollTop();
            }}>{label}{sort.column===id&&<span aria-hidden="true">{sort.asc?' ↑':' ↓'}</span>}</button>
          </th>)}</tr></thead>
          <tbody>{visible.map(row=><tr key={row.id} className={row.id===selected?'selected':''} onClick={()=>onSelect(row.id)}>
            <td className="watch-flag-cell"><button className="watch-flag"
              aria-label={(marked.has(row.id)?'Снять флажок ':'Отметить флажком ')+row.symbol}
              aria-pressed={marked.has(row.id)} onClick={e=>{e.stopPropagation();toggleFavorite(row.id);}}><Flag/></button></td>
            <td><button className="watch-ticker" aria-current={row.id===selected?'true':undefined}
              onClick={e=>{e.stopPropagation();onSelect(row.id);}}>{row.symbol.replace(/USDT$/,'')}</button></td>
            <td className={row.priceChange24h===null||row.priceChange24h===0?'':row.priceChange24h>0?'positive':'negative'}>
              {row.priceChange24h===null?'—':signed.format(row.priceChange24h)+'%'}</td>
            <td title={row.trades24h===null?'Биржа не передала число сделок':undefined}>{row.trades24h===null?'—':compact.format(row.trades24h)}</td>
            <td>{percent(row.volatility24h)}</td>
            <td>{percent(row.natr5m)}</td>
          </tr>)}</tbody>
        </table>
        {!visible.length&&<p className="watch-empty">{snapshot?.exchange!==exchange?'Загрузка…':'Монет по этому фильтру нет'}</p>}
      </div>
    </aside>
  </section>;
}

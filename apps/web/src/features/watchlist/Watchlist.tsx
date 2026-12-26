import {CoinGlassLink} from '../chart/CoinGlassLink.tsx';
import {VatagaButton} from '../chart/Vataga.tsx';
import {withTimeout} from '../../request-signal.ts';
import {exchanges,exchangeNames,instrumentExchange} from '../../../../../packages/contracts/src/exchanges.ts';
import {useVisibleEffect} from '../../visible-effect.ts';
import {storage} from '../../storage.ts';
import {useContext,useEffect,useId,useMemo,useRef,useState} from 'react';
import {ChartScreenActive} from '../chart/chart-loading.ts';
import {instrumentSchema} from '../../../../../packages/contracts/src/market.ts';
import type {Exchange,WatchlistRow} from '../../../../../packages/contracts/src/market.ts';
import {normalizeSymbolQuery} from '../../../../../packages/contracts/src/symbols.ts';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import {LayoutEditor,useLayout} from '../chart/Layouts.tsx';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {ChartCache} from '../chart/chart-cache.ts';
import {LiveChart} from '../chart/LiveChart.tsx';
import {api,instrumentQuote} from '../../api.ts';
import {FavoriteButton,Flag,removeInactive,useFavorites} from './Favorites.tsx';
import {InstrumentPlots} from '../chart/InstrumentPlots.tsx';
import {CardMetrics} from '../screener/CardMetrics.tsx';
import {attentionFields,attentionKey,isAttentionDim,readAttention,validAttentionThreshold} from './watchlist-attention.ts';
import './watchlist.css';
import type {WatchFeed} from '../market-grid/use-market-grid.ts';
import {NatrCoverage} from './NatrCoverage.tsx';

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
const pageSize=60;
const turnoverKey='kontur.watch.turnover24h';
function readTurnover(){
  const value=storage.getItem(turnoverKey)??'';
  return /^-?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(value)&&Number.isFinite(Number(value))?value:'';
}
const empty:WatchlistRow[]=[];
const decimal=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const signed=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const compact=new Intl.NumberFormat('ru-RU',{notation:'compact',maximumFractionDigits:1});
const percent=(value:number|null)=>value==null?'—':decimal.format(value)+'%';

export function Watchlist({selected,onSelect,charts,onOpen,initialDepth,feed}:{
  feed:WatchFeed;
  selected:string;onSelect:(id:string)=>void;charts:ChartCache;onOpen:(id:string,frame:ChartFrame,ids:string[])=>void;initialDepth:number;
}) {
  const [exchange,setExchange]=useState<Exchange>(()=>instrumentExchange(selected)??exchanges[0]);
  const {market,publish}=feed;
  const snapshot=feed.snapshots[exchange];
  const [query,setQuery]=useState('');
  const favorites=useFavorites();
  const {frames}=useLayout();
  const [attention,setAttention]=useState(readAttention);
  const settingsId=useId(),settingsPanel=useRef<HTMLDivElement>(null);
  const [settingsOpen,setSettingsOpen]=useState(false);
  const [attentionDrafts,setAttentionDrafts]=useState(()=>Object.fromEntries(
    attentionFields.map(({key})=>[key,String(attention.thresholds[key])])));
  const marked=useMemo(()=>new Set(favorites),[favorites]);
  const [onlyFavorites,setOnlyFavorites]=useState(false);
  const [sort,setSort]=useState<{column:Column;asc:boolean}>(()=>({column:marked.has(selected)?'favorites':'natr5m',asc:false}));
  const [minimum,setMinimum]=useState<Partial<Record<(typeof metrics)[number],string>>>(()=>({turnover24h:readTurnover()}));
  const [error,setError]=useState('');
  const [copyStatus,setCopyStatus]=useState<{id:string;message:string}>();
  const priority=useRef<string[]>([]);
  const missingVisible=useRef(false);
  const active=useContext(ChartScreenActive);
  const list=useRef<HTMLDivElement>(null);
  const [limit,setLimit]=useState(pageSize);
  const [offset,setOffset]=useState(0);
  const rows=snapshot?.rows??empty;
  const current=rows.find(row=>row.id===selected);
  // Absence from the unfiltered catalogue only triggers a check. Only the server can confirm a delisting.
  const missing=useMemo(()=>{
    if(!rows.length)return '';
    const live=new Set(rows.map(row=>row.id));
    return favorites.filter(id=>id.startsWith(exchange+':')&&!live.has(id)&&instrumentSchema.safeParse(id).success).join(',');
  },[rows,exchange,favorites]);
  useVisibleEffect(()=>{
    if(!missing)return;
    const controller=new AbortController();
    const {signal}=controller;
    async function check(){
      const inactive=new Set<string>();
      for(const id of missing.split(',')){
        if(signal.aborted)return;
        try{
          const quote=await instrumentQuote(id,withTimeout(signal,10_000));
          if(quote.id===id&&quote.status==='inactive')inactive.add(id);
        }catch{/* Leave unconfirmed favorites alone. */}
      }
      if(signal.aborted||!inactive.size)return;
      removeInactive(inactive);
    }
    void check();
    return ()=>controller.abort();
  },[missing]);
  useEffect(()=>{
    function sync(event:StorageEvent){
      if(event.key!==turnoverKey&&event.key!==null)return;
      const turnover24h=readTurnover();
      setMinimum(prev=>({...prev,turnover24h}));
      scrollTop();
    }
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[]);
  const candidates=useMemo(()=>{
    const matches=query?rows.filter(row=>row.symbol.includes(query)):rows.filter(row=>
      (!onlyFavorites||marked.has(row.id))&&metrics.every(key=>key==='natr5m'||!minimum[key]||row[key]!=null&&Number(row[key])>=Number(minimum[key])));
    const exact=query&&(matches.find(row=>row.symbol===query)??matches.find(row=>row.symbol===query+'USDT'));
    const direction=sort.asc?1:-1;
    const column=sort.column;
    return matches.sort((a,b)=>{
      if(exact&&(a===exact||b===exact))return Number(b===exact)-Number(a===exact);
      if(column==='favorites') return Number(marked.has(b.id))-Number(marked.has(a.id))||a.symbol.localeCompare(b.symbol);
      const x=a[column],y=b[column];
      if(x===null||y===null) return x===y?0:x===null?1:-1;
      return direction*(typeof x==='number'&&typeof y==='number'?x-y:String(x).localeCompare(String(y)));
    });
  },[rows,query,onlyFavorites,minimum,marked,sort]);
  const visible=useMemo(()=>query||!minimum.natr5m?candidates:
    candidates.filter(row=>row.natr5m!=null&&row.natr5m>=Number(minimum.natr5m)),[candidates,query,minimum.natr5m]);
  // Keep the unfiltered viewport eligible while NATR itself is still unknown.
  const pending=visible===candidates?[]:candidates.slice(offset,offset+16).filter(row=>row.natr5m==null);
  const viewport=visible.slice(offset,offset+16);
  missingVisible.current=viewport.some(row=>row.natr5m==null);
  priority.current=[...new Set([selected,...viewport.map(row=>row.id),...pending.map(row=>row.id)]
    .filter(id=>id.startsWith(exchange+':')))].slice(0,18);
  const hasRows=rows.length>0;
  useVisibleEffect(()=>{
    if(!active)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let visibleBatches=0;
    async function load() {
      try{
        // Get the catalogue first. Reserve up to three six-symbol batches for the
        // viewport, then scan the exchange even if a visible symbol has no history.
        const scan=market&&hasRows&&(!missingVisible.current||visibleBatches>=3);
        const params=new URLSearchParams({exchange,priority:hasRows?priority.current.join(','):'',natr:scan?'market':'visible'});
        const rows=await api<WatchlistRow[]>('watchlist?'+params,{signal:withTimeout(controller.signal,12000)});
        if(hasRows)visibleBatches++;
        if(!controller.signal.aborted) {publish(exchange,rows);setError('');}
      }catch(error){
        if(!controller.signal.aborted) setError((error as Error).message);
      }finally{
        if(!controller.signal.aborted) timer=setTimeout(()=>void load(),6000);
      }
    }
    void load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[exchange,active,market,hasRows,publish]);
  useEffect(()=>{
    if(!query&&!current&&visible.length) onSelect(visible[0].id);
  },[query,current,visible,onSelect]);

  useEffect(()=>{
    storage.setItem(attentionKey,JSON.stringify(attention));
  },[attention]);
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
    setLimit(pageSize);
  }
  return <section className="watchlist" aria-label="Список наблюдения">
    <div className="watch-main">
      <div className="watch-heading">
        <h1>{current?<button className="ticker watch-copy-ticker" type="button" data-tooltip="Копировать тикер"
          onClick={()=>void copyTicker(current)}>{current.symbol}<span aria-hidden="true">⧉</span></button>:'Список наблюдения'}</h1>
        {current&&<span className="exchange">{exchangeNames[current.exchange]}</span>}
        {current&&<FavoriteButton id={current.id} current/>}
        {current&&<CardMetrics key={current.id} id={current.id} placement="header"/>}
        <span className="watch-copy-status" role="status">{copyStatus&&copyStatus.id===current?.id?copyStatus.message:''}</span>
        {current&&<VatagaButton id={current.id}/>}
        {current&&<CoinGlassLink id={current.id}/>}
      </div>
      {current?<LiveChart cache={charts} id={current.id}>{chart=>
        <InstrumentPlots key={current.id} id={current.id} chart={chart} onOpen={(id,frame)=>onOpen(id,frame,visible.map(v=>v.id))} initialDepth={initialDepth}
        target="watch"/>}</LiveChart>:
        <div className="watch-placeholder">{snapshot?.rows?'Выбери инструмент в списке':'Загружаю инструменты…'}</div>}
    </div>
    <aside className="watch-sidebar">
      <header><h2>Список наблюдения</h2>
        <div className="watch-sidebar-actions"><div className="segment watch-exchanges" role="group" aria-label="Биржа списка наблюдения">
          {exchanges.map(venue=><button type="button" key={venue} aria-pressed={exchange===venue}
            onClick={()=>{setExchange(venue);scrollTop();}}>{exchangeNames[venue]}</button>)}
        </div><button type="button" className="watch-settings-toggle" aria-label="Настройки списка наблюдения"
          data-tooltip="Настройки списка наблюдения" popoverTarget={settingsId} aria-expanded={settingsOpen}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m9 3-.7 2.4-2.1 1L4 6l-2 3.5 1.8 1.7v2L2 15l2 3.5 2.2-.4 2.1 1L9 21h4l.7-2 2.1-1 2.2.4 2-3.5-1.8-1.7v-2L20 9.5 18 6l-2.2.4-2.1-1L13 3Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/><circle cx="11" cy="12" r="3" stroke="currentColor" strokeWidth="1.5"/></svg>
        </button></div>
      </header>
      <div ref={settingsPanel} id={settingsId} popover="auto" role="dialog" aria-label="Параметры списка наблюдения"
        className="watch-settings-panel" onToggle={event=>setSettingsOpen(event.currentTarget.matches(':popover-open'))}>
        <div className="watch-settings-heading"><strong>Настройки списка</strong><button type="button" aria-label="Закрыть настройки списка" data-tooltip="Закрыть" onClick={()=>settingsPanel.current?.hidePopover()}>×</button></div>
        <details className="watch-layout-settings">
          <summary>Сетка графиков <span>{frames.length} · {frames.join('  ')}</span></summary>
          <p>Эта сетка применяется и в мульти-ТФ во всех разделах.</p>
          <LayoutEditor compact/>
        </details>
        <section className="watch-thresholds">
          <h3>Фильтры по показателям</h3>
          <div>{metrics.map(key=><label key={key}>{filterLabels[key]}
            <input type="number" step="any" value={minimum[key]??''} onChange={e=>{
              const value=e.target.value;
              if(key==='turnover24h')storage.setItem(turnoverKey,value);
              setMinimum(prev=>({...prev,[key]:value}));scrollTop();
            }}/></label>)}</div>
        </section>
        <section className="watch-thresholds watch-attention">
          <h3>Яркость показателей</h3>
          <label className="watch-attention-toggle"><input type="checkbox" checked={attention.enabled}
            onChange={event=>setAttention(previous=>({...previous,enabled:event.target.checked}))}/>
            Приглушать слабые показатели</label>
          <p>Ниже порога — менее ярко. Монеты остаются в списке.</p>
          <div>{attentionFields.map(({key,label,min,max,step})=><label key={key}>{label}
            <input type="number" min={min} max={max} step={step} disabled={!attention.enabled}
              value={attentionDrafts[key]} onChange={event=>{
                const draft=event.target.value;
                setAttentionDrafts(previous=>({...previous,[key]:draft}));
                const value=Number(draft);
                if(draft.trim()&&validAttentionThreshold(key,value))
                  setAttention(previous=>({...previous,thresholds:{...previous.thresholds,[key]:value}}));
              }} onBlur={()=>setAttentionDrafts(previous=>({...previous,[key]:String(attention.thresholds[key])}))}/>
          </label>)}</div>
        </section>
      </div>
      <div className="watch-filters">
        <input aria-label="Поиск монеты" placeholder="Поиск по всей бирже" value={query} onKeyDown={event=>{
          if(event.key!=='Enter'||event.nativeEvent.isComposing||!query||!visible.length)return;
          const first=visible[0];
          if(visible.length===1||first.symbol===query||first.symbol===query+'USDT')onSelect(first.id);
        }} onChange={e=>{
          setQuery(normalizeSymbolQuery(e.target.value));scrollTop();
        }}/>
        <button aria-pressed={onlyFavorites} onClick={()=>{setOnlyFavorites(!onlyFavorites);scrollTop();}}>Избранное</button>
      </div>
      <NatrCoverage rows={rows} market={market} onMarket={feed.setScan}/>
      {error&&<p className="error watch-error" role="alert">{error}</p>}
      <div className="watch-table-scroll" ref={list} onScroll={event=>setOffset(Math.floor(event.currentTarget.scrollTop/34))}>
        <table className="watch-table">
          <thead><tr><th className="watch-flag-cell" aria-sort={sort.column==='favorites'?'descending':'none'}>
            <button className="watch-flag" aria-label="Сначала отмеченные монеты" data-tooltip="Сначала отмеченные монеты"
              onClick={()=>{setSort({column:'favorites',asc:false});scrollTop();}}><Flag/></button>
          </th>{columns.map(([id,label,title])=><th key={id}
            aria-sort={sort.column===id?(sort.asc?'ascending':'descending'):'none'}>
            <button data-tooltip={title} onClick={()=>{
              setSort({column:id,asc:sort.column===id?!sort.asc:id==='symbol'});scrollTop();
            }}>{label}{sort.column===id&&<span aria-hidden="true">{sort.asc?' ↑':' ↓'}</span>}</button>
          </th>)}</tr></thead>
          <tbody>{visible.slice(0,limit).map(row=><tr key={row.id} tabIndex={0} aria-selected={row.id===selected}
            className={row.id===selected?'selected':''} onClick={()=>onSelect(row.id)} onKeyDown={event=>{
              if(event.target!==event.currentTarget||!['Enter',' '].includes(event.key)) return;
              event.preventDefault();
              onSelect(row.id);
            }}>
            <td className="watch-flag-cell"><FavoriteButton id={row.id}/></td>
            <td>{query?<><button type="button" className="watch-ticker" aria-label={'Открыть '+row.symbol}>
              {row.symbol.replace(/USDT$/,'')}</button><CopyTicker symbol={row.symbol}>⧉</CopyTicker></>:
              <CopyTicker symbol={row.symbol} className="watch-ticker" aria-current={row.id===selected?'true':undefined}>{row.symbol.replace(/USDT$/,'')}</CopyTicker>}</td>
            <td className={[
              row.priceChange24h==null||row.priceChange24h===0?'':row.priceChange24h>0?'positive':'negative',
              isAttentionDim(attention,'priceChange24h',row.priceChange24h)?'attention-dim':'',
            ].filter(Boolean).join(' ')}>
              {row.priceChange24h==null?'—':signed.format(row.priceChange24h)+'%'}</td>
            <td className={isAttentionDim(attention,'trades24h',row.trades24h)?'attention-dim':''}
              data-tooltip={row.trades24h==null?'Биржа не передала число сделок':undefined}>{row.trades24h==null?'—':compact.format(row.trades24h)}</td>
            <td className={isAttentionDim(attention,'volatility24h',row.volatility24h)?'attention-dim':''}>{percent(row.volatility24h)}</td>
            <td title={row.natrAsOf?'Закрытие свечи · '+new Date(row.natrAsOf).toLocaleTimeString('ru-RU'):undefined}
              className={isAttentionDim(attention,'natr5m',row.natr5m)?'attention-dim':''}>{percent(row.natr5m)}</td>
          </tr>)}</tbody>
        </table>
        {visible.length>limit&&<button type="button" className="watch-more" onClick={()=>{
          setLimit(previous=>previous+pageSize);
          requestAnimationFrame(()=>list.current?.querySelectorAll<HTMLTableRowElement>('tbody tr')[limit]?.focus());
        }}>Показать ещё {Math.min(pageSize,visible.length-limit)} · всего {visible.length}</button>}
        {!visible.length&&<p className="watch-empty">{!snapshot?.rows?'Загрузка…':'Монет по этому фильтру нет'}</p>}
      </div>
    </aside>
  </section>;
}

import {useEffect,useMemo,useState} from 'react';
import type {Exchange,WatchlistRow} from '../../../../../packages/contracts/src/market.ts';
import {chartFrames} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {api} from '../../api.ts';
import {ScreenerChart} from '../chart/ScreenerChart.tsx';
import {ChartZoomButton,useSharedChartZoom} from '../chart/SharedZoom.tsx';
import {Timeframes} from '../chart/Timeframes.tsx';
import {ChartOpenButtons} from '../chart/ChartOpenButtons.tsx';
import {MetricHint} from '../screener/CardMetrics.tsx';
import './market-grid.css';

const exchanges=['binance','bybit'] as const;
const exchangeNames={binance:'Binance',bybit:'Bybit'};
const pageSize=9;
const maxPages=3;
const rankings={
  gain:{label:'Рост цены',metric:'priceChange24h',title:'Наибольший рост цены за 24 часа'},
  loss:{label:'Падение цены',metric:'priceChange24h',title:'Наибольшее падение цены за 24 часа'},
  volatility:{label:'Волатильность',metric:'volatility24h',title:'Диапазон цены за 24 часа относительно минимума'},
  natr:{label:'NATR',metric:'natr5m',title:'Нормализованный ATR, период 14, таймфрейм 5 минут'},
} as const;
type Ranking=keyof typeof rankings;
type Venue=Exchange|'all';
type Snapshot={rows?:WatchlistRow[];at?:number;failed?:boolean};

export function useMarketGrid(active:boolean) {
  const [venue,setVenue]=useState<Venue>('all');
  const [ranking,setRanking]=useState<Ranking>('gain');
  const [page,setPage]=useState(1);
  const chartZoom=useSharedChartZoom();
  const [frame,setFrame]=useState<ChartFrame>(()=>chartFrames.find(frame=>frame===localStorage.getItem('kontur.marketGrid.frame'))??'5m');
  const [snapshots,setSnapshots]=useState<Partial<Record<Exchange,Snapshot>>>({});
  const selected=venue==='all'?exchanges:[venue];
  const interval=ranking==='natr'?8000:15000;
  useEffect(()=>{
    if(!active) return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function refresh() {
      await Promise.all((venue==='all'?exchanges:[venue]).map(async exchange=>{
        try{
          const rows=await api<WatchlistRow[]>('watchlist?exchange='+exchange,{signal:controller.signal});
          if(!controller.signal.aborted) setSnapshots(prev=>({...prev,[exchange]:{rows,at:Date.now()}}));
        }catch{
          if(!controller.signal.aborted) setSnapshots(prev=>({...prev,[exchange]:{...prev[exchange],failed:true}}));
        }
      }));
      if(!controller.signal.aborted) timer=setTimeout(()=>void refresh(),interval);
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[active,venue,interval]);
  const roster=useMemo(()=>(venue==='all'?exchanges:[venue]).flatMap(exchange=>snapshots[exchange]?.rows??[]),[venue,snapshots]);
  const natrCount=roster.filter(row=>row.natr5m!==null).length;
  const ranked=useMemo(()=>{
    const {metric}=rankings[ranking];
    const direction=ranking==='loss'?1:-1;
    const ordered=roster.filter(row=>{
      const value=row[metric];
      return value!==null&&(ranking==='gain'?value>0:ranking==='loss'?value<0:true);
    }).sort((a,b)=>direction*(a[metric]!-b[metric]!)||a.id.localeCompare(b.id));
    const tickers=new Set<string>();
    const unique:WatchlistRow[]=[];
    for(const row of ordered) {
      if(tickers.has(row.symbol)) continue;
      tickers.add(row.symbol);
      unique.push(row);
      if(unique.length===pageSize*maxPages) break;
    }
    return unique;
  },[roster,ranking]);
  const pageCount=Math.max(1,Math.ceil(ranked.length/pageSize));
  const currentPage=Math.min(page,pageCount);
  const leaders=ranked.slice((currentPage-1)*pageSize,currentPage*pageSize);
  useEffect(()=>setPage(previous=>Math.min(previous,pageCount)),[pageCount]);
  const dates=selected.flatMap(exchange=>snapshots[exchange]?.at??[]);
  const updatedAt=dates.length>0?Math.min(...dates):undefined;
  const pending=selected.some(exchange=>!snapshots[exchange]);
  const failed=selected.filter(exchange=>snapshots[exchange]?.failed).map(exchange=>exchangeNames[exchange]);
  return {venue,ranking,frame,page:currentPage,pageCount,leaders,pending,failed,updatedAt,natrCount,total:roster.length,
    chartZoom,
    changeVenue:(next:Venue)=>{
      if(next===venue) return;
      setVenue(next);
      setPage(1);
    },
    changeRanking:(next:Ranking)=>{
      if(next===ranking) return;
      setRanking(next);
      setPage(1);
    },
    changePage:(next:number)=>{
      if(next===currentPage) return;
      setPage(next);
      window.scrollTo(0,0);
    },
    changeFrame:(next:ChartFrame)=>{
      setFrame(next);
      localStorage.setItem('kontur.marketGrid.frame',next);
    },
  };
}

const time=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const decimal=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const signed=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const percent=(value:number|null,format=decimal)=>value===null?'—':format.format(value)+'%';

export function MarketGrid({market,charts,onOpen,onOpenExpanded,shortcutsEnabled}:{
  market:ReturnType<typeof useMarketGrid>;charts:Record<string,Chart>;onOpen:(id:string,frame:ChartFrame)=>void;
  onOpenExpanded:(id:string,frame:ChartFrame)=>void;shortcutsEnabled:boolean;
}) {
  const {ranking,venue,frame,page,pageCount,leaders,pending,failed,updatedAt,natrCount,total,chartZoom}=market;
  const {enabled,toggle,forChart}=chartZoom;
  const [copyStatus,setCopyStatus]=useState<{message:string}>();
  useEffect(()=>{
    if(!copyStatus)return;
    const timer=setTimeout(()=>setCopyStatus(undefined),2000);
    return ()=>clearTimeout(timer);
  },[copyStatus]);
  async function copyTicker(symbol:string){
    try{
      await navigator.clipboard.writeText(symbol);
      setCopyStatus({message:'Скопирован '+symbol});
    }catch{
      setCopyStatus({message:'Не удалось скопировать '+symbol});
    }
  }
  return <section className="market-grid" aria-labelledby="market-grid-title">
    <header className="market-grid-heading">
      <div><h1 id="market-grid-title">Сетка</h1><p>Лидеры рынка бессрочных контрактов USDT</p></div>
      <div className="segment" role="group" aria-label="Биржа сетки">
        {(['all',...exchanges] as const).map(exchange=><button key={exchange} aria-pressed={venue===exchange}
          onClick={()=>market.changeVenue(exchange)}>{exchange==='all'?'Все биржи':exchangeNames[exchange]}</button>)}
      </div>
    </header>
    <div className="market-grid-controls">
      <div className="segment market-grid-rankings" role="group" aria-label="Критерий отбора">
        {(Object.keys(rankings) as Ranking[]).map(key=><button key={key} title={rankings[key].title}
          aria-pressed={ranking===key} onClick={()=>market.changeRanking(key)}>{rankings[key].label}</button>)}
      </div>
      <div className="market-grid-chart-controls">
        <Timeframes value={frame} label="Таймфрейм сетки" onChange={market.changeFrame}/>
        <ChartZoomButton enabled={enabled} onToggle={toggle} shortcutsEnabled={shortcutsEnabled}/>
      </div>
    </div>
    <div className="market-grid-meta">
      <span role="status">{copyStatus?.message??(ranking==='natr'?`NATR рассчитан для ${natrCount} из ${total} инструментов`:rankings[ranking].title)}</span>
      {updatedAt!==undefined&&<time dateTime={new Date(updatedAt).toISOString()}>Обновлено {time.format(updatedAt)} МСК</time>}
    </div>
    {failed.length>0&&<p className="error" role="status">Не удалось обновить данные · {failed.join(', ')}</p>}
    {leaders.length>0?<div className="market-grid-plots">{leaders.map(row=>{
      const exchange=exchangeNames[row.exchange];
      const change=row.priceChange24h??0;
      const turnover=row.turnover24h==null?null:Number(row.turnover24h);
      return <article className="market-grid-card" data-testid="market-grid-card" key={row.id}>
        <header>
          <div className="market-grid-symbol"><h2><button className="ticker" type="button" title="Копировать тикер"
            aria-label={'Копировать '+row.symbol} onClick={()=>void copyTicker(row.symbol)}>{row.symbol}</button></h2>
            <span className="exchange">{exchange}</span></div>
          <ChartOpenButtons label={`Развернуть график ${row.symbol} · ${exchange}`}
            onOpen={()=>onOpen(row.id,frame)} onOpenExpanded={()=>onOpenExpanded(row.id,frame)}/>
        </header>
        <div className="card-metrics market-grid-metrics" role="group" aria-label="Показатели монеты">
          <MetricHint description="Изменение цены за 24 ч" className={change>0?'positive':change<0?'negative':undefined}>
            {percent(row.priceChange24h,signed)}</MetricHint>
          <MetricHint description="Волатильность за 24 ч · диапазон цены относительно минимума">
            {percent(row.volatility24h)}</MetricHint>
          <MetricHint description="NATR 5м (14) · волатильность закрытых пятиминутных свечей" className="metric-natr">
            {percent(row.natr5m)}</MetricHint>
          <MetricHint description={'Оборот за 24 ч'+(turnover===null?'':' · '+decimal.format(turnover)+' USDT')}>
            {turnover===null?'—':compact.format(turnover)}</MetricHint>
        </div>
        <ScreenerChart key={frame} id={row.id} chart={charts[row.id]} frame={frame} overview sharedZoom={forChart(row.id)}/>
      </article>;
    })}</div>:<div className="empty market-grid-empty" role="status">
      {pending?'Загружаю рынок…':failed.length&&!total?'Данные рынка временно недоступны':
        ranking==='natr'&&total?'Рассчитываю NATR по закрытым свечам…':'По этому критерию пока нет инструментов'}
    </div>}
    {leaders.length>0&&<nav className="market-grid-pages" aria-label="Страницы сетки">
      <button type="button" className="market-grid-arrow" aria-label="Предыдущая страница" disabled={page===1}
        onClick={()=>market.changePage(page-1)}>‹</button>
      {Array.from({length:pageCount},(_,index)=>index+1).map(number=><button type="button" key={number}
        aria-current={page===number?'page':undefined} onClick={()=>market.changePage(number)}>{number}</button>)}
      <button type="button" className="market-grid-arrow" aria-label="Следующая страница" disabled={page===pageCount}
        onClick={()=>market.changePage(page+1)}>›</button>
      <span aria-live="polite">Страница {page} из {pageCount}</span>
    </nav>}
  </section>;
}

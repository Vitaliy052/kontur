import {useMarketGrid} from './use-market-grid.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {ScreenerChart} from '../chart/ScreenerChart.tsx';
import {ChartZoomButton} from '../chart/SharedZoom.tsx';
import {Timeframes} from '../chart/Timeframes.tsx';
import {ChartOpenButtons} from '../chart/ChartOpenButtons.tsx';
import {MetricHint} from '../screener/CardMetrics.tsx';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import './market-grid.css';
const exchangeNames={binance:'Binance',bybit:'Bybit'};
const rankings={
  gain:{label:'Рост цены',metric:'priceChange24h',title:'Наибольший рост цены за 24 часа'},
  loss:{label:'Падение цены',metric:'priceChange24h',title:'Наибольшее падение цены за 24 часа'},
  volatility:{label:'Волатильность',metric:'volatility24h',title:'Диапазон цены за 24 часа относительно минимума'},
  natr:{label:'NATR',metric:'natr5m',title:'Нормализованный ATR, период 14, таймфрейм 5 минут'},
} as const;
type Ranking=keyof typeof rankings;
const decimal=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const signed=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const percent=(value:number|null,format=decimal)=>value===null?'—':format.format(value)+'%';

export function MarketGrid({market,charts,onOpen,onOpenExpanded,shortcutsEnabled}:{
  market:ReturnType<typeof useMarketGrid>;charts:Record<string,Chart>;onOpen:(id:string,frame:ChartFrame)=>void;
  onOpenExpanded:(id:string,frame:ChartFrame)=>void;shortcutsEnabled:boolean;
}) {
  const {ranking,frame,page,pageCount,leaders,pending,failed,total,chartZoom}=market;
  const {enabled,toggle,forChart}=chartZoom;
  return <section className="market-grid" aria-label="Сетка">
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
    {failed.length>0&&<p className="error" role="status">Не удалось обновить данные · {failed.join(', ')}</p>}
    {leaders.length>0?<div className="market-grid-plots">{leaders.map(row=>{
      const exchange=exchangeNames[row.exchange];
      const change=row.priceChange24h??0;
      const turnover=row.turnover24h==null?null:Number(row.turnover24h);
      return <article className="market-grid-card" data-testid="market-grid-card" key={row.id}>
        <header>
          <div className="market-grid-symbol"><h2><CopyTicker symbol={row.symbol}/></h2>
            <span className="exchange">{exchange}</span></div>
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
          <ChartOpenButtons label={`Развернуть график ${row.symbol} · ${exchange}`}
            onOpen={()=>onOpen(row.id,frame)} onOpenExpanded={()=>onOpenExpanded(row.id,frame)}/>
        </header>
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

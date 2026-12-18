import type {ReactNode} from 'react';
import {exchangeNames} from '../../../../../packages/contracts/src/exchanges.ts';
import {rankings,type Ranking,type useMarketGrid} from './use-market-grid.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {ChartCache} from '../chart/chart-cache.ts';
import {LiveChart} from '../chart/LiveChart.tsx';
import {ScreenerChart} from '../chart/ScreenerChart.tsx';
import {ChartZoomButton} from '../chart/SharedZoom.tsx';
import {Timeframes} from '../chart/Timeframes.tsx';
import {ChartOpenButtons} from '../chart/ChartOpenButtons.tsx';
import {MetricHint} from '../screener/CardMetrics.tsx';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import {ChartPages} from '../chart/ChartPages.tsx';
import './market-grid.css';
import {NatrCoverage} from '../watchlist/NatrCoverage.tsx';
import {Flag} from '../watchlist/Favorites.tsx';
const decimal=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const signed=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const percent=(value:number|null,format=decimal)=>value===null?'—':format.format(value)+'%';

export function MarketGrid({rail,railToggle,market,charts,onOpen,onOpenExpanded,onMark,shortcutsEnabled,initialDepth}:{
  rail:ReactNode;railToggle:ReactNode;
  market:ReturnType<typeof useMarketGrid>;charts:ChartCache;onOpen:(id:string,frame:ChartFrame)=>void;
  onMark:(id:string)=>void;onOpenExpanded:(id:string,frame:ChartFrame)=>void;shortcutsEnabled:boolean;initialDepth:number;
}) {
  const {ranking,frame,page,pageCount,leaders,pending,failed,total,chartZoom}=market;
  const {enabled,toggle,forChart}=chartZoom;
  return <section className="market-grid" aria-label="Сетка">
    <div className="market-grid-controls obs-tools">
      {railToggle}
      <div className="segment market-grid-rankings" role="group" aria-label="Критерий отбора">
        {(Object.keys(rankings) as Ranking[]).filter(key=>import.meta.env?.MODE!=='browser'||key!=='natr').map(key=><button key={key} data-tooltip={rankings[key].title}
          aria-pressed={ranking===key} onClick={()=>market.changeRanking(key)}>{key==='flags'&&<Flag/>}{rankings[key].label}</button>)}
      </div>
      <div className="market-grid-chart-controls">
        <Timeframes value={frame} label="Таймфрейм сетки" onChange={market.changeFrame}/>
        <ChartZoomButton enabled={enabled} onToggle={toggle} shortcutsEnabled={shortcutsEnabled}/>
      </div>
    </div>
    {failed.length>0&&<p className="error" role="status">Не удалось обновить данные · {failed.join(', ')}</p>}
    {ranking==='natr'&&<NatrCoverage rows={market.roster} market={market.scan} onMarket={market.setScan}/>}
    <div className="board-body">{rail}
    {leaders.length>0?<div className="market-grid-plots" ref={market.layout.ref} style={market.layout.style}>{leaders.map(row=>{
      const exchange=exchangeNames[row.exchange];
      const change=row.priceChange24h??0;
      const turnover=row.turnover24h==null?null:Number(row.turnover24h);
      return <article className="market-grid-card" data-testid="market-grid-card" key={row.id}>
        <header>
          <div className="market-grid-symbol"><h2><CopyTicker symbol={row.symbol}/></h2>
            <span className="exchange" data-venue={row.exchange}>{exchange}</span></div>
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
          <ChartOpenButtons onMark={onMark} id={row.id} label={`Развернуть график ${row.symbol} · ${exchange}`}
            onOpen={()=>onOpen(row.id,frame)} onOpenExpanded={()=>onOpenExpanded(row.id,frame)}/>
        </header>
        <LiveChart cache={charts} id={row.id}>{chart=>
          <ScreenerChart onExpand={()=>onOpenExpanded(row.id,frame)} key={frame} id={row.id} chart={chart} frame={frame} initialDepth={initialDepth} overview sharedZoom={forChart(row.id)}/>}</LiveChart>
      </article>;
    })}</div>:<div className="empty market-grid-empty" role="status">
      {ranking==='flags'&&!market.flagCount?'Пока нет отмеченных инструментов. Нажмите флажок рядом с тикером.':
        pending?'Загружаю рынок…':failed.length&&!total?'Данные рынка временно недоступны':
        ranking==='flags'?'Отмеченные инструменты сейчас недоступны.':
        ranking==='natr'&&total?(market.scan?'Рассчитываю NATR по закрытым свечам…':'Нет рассчитанных монет. Для загрузки свечей включите «Весь рынок».'):'По этому критерию пока нет инструментов'}
    </div>}
    </div>
    {leaders.length>0&&<ChartPages label="Страницы сетки" page={page} pageCount={pageCount} onChange={market.changePage}/>}
  </section>;
}

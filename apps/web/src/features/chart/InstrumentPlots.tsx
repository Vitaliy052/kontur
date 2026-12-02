import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import {CardMetrics} from '../screener/CardMetrics.tsx';
import {ScreenerChart} from './ScreenerChart.tsx';
import {frameLabels} from './Timeframes.tsx';
import {watchlistArchiveDays} from './chart-data.ts';

const watchFrames:readonly ChartFrame[]=['1m','5m','15m','4h'];

export function InstrumentPlots({id,chart,onOpen,showMetrics=false,signal,at,initialDepth}:{
  id:string;chart?:Chart;onOpen?:(id:string,frame:ChartFrame)=>void;showMetrics?:boolean;
  signal?:Signal;at?:number;initialDepth?:number;
}){
  return <div className="watch-plots">{watchFrames.map(frame=><section className="watch-plot"
    key={frame+'|'+(at??'now')} aria-label={frameLabels[frame]}>
    <header>
      <h2>{frameLabels[frame]}</h2>
      {showMetrics&&frame==='1m'&&<CardMetrics id={id} placement="header"/>}
      {onOpen&&<button type="button" title="Развернуть график" aria-label={'Развернуть '+frameLabels[frame]} onClick={()=>onOpen(id,frame)}>↗</button>}
    </header>
    <ScreenerChart id={id} chart={chart} frame={frame} withOi cardDepth={initialDepth}
      archiveDays={watchlistArchiveDays(frame,initialDepth)}
      at={at} signals={signal?[signal]:undefined} showSignalMarkers={Boolean(signal)}/>
    <footer>Открытый интерес</footer>
  </section>)}</div>;
}

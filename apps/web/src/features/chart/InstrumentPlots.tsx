import {chartFrames} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import {ChartOptionPicker} from './ChartOptionPicker.tsx';
import {ScreenerChart} from './ScreenerChart.tsx';
import {frameLabels} from './Timeframes.tsx';
import {watchlistArchiveDays} from './chart-data.ts';
import {useInstrumentQuote} from './use-chart-fallback.tsx';

const expandedFrames:readonly ChartFrame[]=['1m','5m','15m','1h'];
const frameOptions=chartFrames.map(value=>({value,label:frameLabels[value]}));

export function InstrumentPlots({id,chart,onOpen,signal,at,initialDepth,frames=expandedFrames,onFrameChange}:{
  id:string;chart?:Chart;onOpen?:(id:string,frame:ChartFrame)=>void;
  signal?:Signal;at?:number;initialDepth?:number;
  frames?:readonly ChartFrame[];onFrameChange?:(index:number,frame:ChartFrame)=>void;
}){
  const quoteFeed=useInstrumentQuote(id,chart,at===undefined);
  return <div className="watch-plots" data-count={frames.length}>{frames.map((frame,index)=><section className="watch-plot"
    key={index} aria-label={frameLabels[frame]}>
    <header>
      {onFrameChange?<ChartOptionPicker label={'Таймфрейм графика '+(index+1)} value={frame}
        options={frameOptions} onChange={next=>onFrameChange(index,next)}/>:<h2>{frameLabels[frame]}</h2>}
      {onOpen&&<button type="button" data-tooltip="Развернуть график" aria-label={'Развернуть '+frameLabels[frame]} onClick={()=>onOpen(id,frame)}>↗</button>}
    </header>
    <ScreenerChart key={frame+'|'+(at??'now')} id={id} chart={chart} frame={frame} withOi cardDepth={initialDepth}
      archiveDays={watchlistArchiveDays(frame,initialDepth)}
      at={at} signals={signal?[signal]:undefined} showSignalMarkers={Boolean(signal)} sharedQuote={quoteFeed}/>
    <footer>Открытый интерес</footer>
  </section>)}</div>;
}

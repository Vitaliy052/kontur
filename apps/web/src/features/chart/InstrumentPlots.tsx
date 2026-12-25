import {useContext,useState} from 'react';
import {FormationContext,formationFrame} from '../formations/formation-overlay.ts';
import {chartFrames,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import {ChartOptionPicker} from './ChartOptionPicker.tsx';
import {ScreenerChart} from './ScreenerChart.tsx';
import {frameLabels} from './Timeframes.tsx';
import {useChartVisibility} from './chart-loading.ts';
import {useInstrumentQuote} from './use-chart-fallback.tsx';
import {useLayout,patterns} from './Layouts.tsx';
import {Snapshot} from './Snapshot.tsx';

const frameOptions=chartFrames.map(value=>({value,label:frameLabels[value]}));
const tracks=(n:number,v:number)=>n===2?v+'fr '+(1-v)+'fr':'repeat('+n+',minmax(0,1fr))';
export function InstrumentPlots({id,chart,onOpen,signal,at,initialDepth,target='expanded'}:{
  id:string;chart?:Chart;onOpen?:(id:string,frame:ChartFrame)=>void;
  signal?:Signal;at?:number;initialDepth:number;target?:'watch'|'expanded';
}){
  const {visible,observe}=useChartVisibility();
  const quoteFeed=useInstrumentQuote(id,chart,visible&&at===undefined);
  const {layout,change,setFrame,frames:saved}=useLayout();
  const formation=useContext(FormationContext);
  const [override,setOverride]=useState<ChartFrame>();
  // Keep the user's saved multi-chart layout intact when opening an overlay.
  const overlay=formation&&formationFrame(formation.item);
  const first=overlay&&!saved.includes(overlay)?(override??overlay):undefined;
  const frames=first?[first,...saved.slice(1)]:saved;
  const rows=patterns[layout.pattern].slice(1),cols=rows[0].length;
  function divider(axis:'x'|'y'){
    const horizontal=axis==='x';
    return <div className={'layout-divider '+axis} style={{[horizontal?'left':'top']:layout[axis]*100+'%'}}
      onDoubleClick={()=>change({[axis]:.5})} onPointerDown={event=>event.currentTarget.setPointerCapture(event.pointerId)}
      onPointerMove={event=>{
        if(!event.currentTarget.hasPointerCapture(event.pointerId))return;
        const box=event.currentTarget.parentElement!.getBoundingClientRect();
        const value=horizontal?(event.clientX-box.left)/box.width:(event.clientY-box.top)/box.height;
        change({[axis]:Math.max(.25,Math.min(.75,value))});
      }}/>;
  }
  return <div ref={observe} className="watch-plots workspace-plots" data-count={frames.length}
    style={{gridTemplateColumns:tracks(cols,layout.x),gridTemplateRows:tracks(rows.length,layout.y),
      gridTemplateAreas:rows.map(r=>'"'+r.split('').join(' ')+'"').join(' '),
      height:target==='watch'?'calc(100dvh - 154px)':'calc(94dvh - '+(signal?154:110)+'px)',minHeight:rows.length*225}}>
    {frames.map((frame,index)=><section className="watch-plot" style={{gridArea:'abcdef'[index]}} key={index} aria-label={frameLabels[frame]}>
      <header>
        <ChartOptionPicker label={'Таймфрейм графика '+(index+1)} value={frame} options={frameOptions} onChange={next=>first&&index===0?setOverride(next):setFrame(index,next)}/>
        {formation&&overlay&&index===0&&!frames.includes(overlay)&&<small>{'line' in formation.item?'Наклонная':'Тренд'} на {frameLabels[overlay]}</small>}
        <Snapshot title={id.split(':')[2]+' · '+frameLabels[frame]}/>
        {onOpen&&<button type="button" data-tooltip="Развернуть график" aria-label={'Развернуть '+frameLabels[frame]} onClick={()=>onOpen(id,frame)}>↗</button>}
      </header>
      <ScreenerChart id={id} chart={chart} frame={frame} withOi initialDepth={initialDepth}
        at={at} signals={signal?[signal]:undefined} showSignalMarkers={Boolean(signal)} sharedQuote={quoteFeed}/>
      <footer>Открытый интерес</footer>
    </section>)}
    {cols===2&&divider('x')}{rows.length===2&&divider('y')}
  </div>;
}

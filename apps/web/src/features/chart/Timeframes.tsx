import {chartFrames} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';

export const frameLabels:Record<ChartFrame,string>={'1m':'1м','3m':'3м','5m':'5м','15m':'15м','1h':'1 час','4h':'4 часа','1d':'Сутки'};

export function Timeframes({value,onChange,label}:{value:ChartFrame;onChange:(frame:ChartFrame)=>void;label:string}) {
  return <div className="segment timeframe-selector" role="group" aria-label={label}>
    {chartFrames.map(frame=><button key={frame} type="button" aria-pressed={frame===value} onClick={()=>onChange(frame)}>{frameLabels[frame]}</button>)}
  </div>;
}

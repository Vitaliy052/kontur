import {useCallback,useEffect,useState} from 'react';
import type {SharedChartZoom} from './MarketChart.tsx';
import {hotkeyLabel} from './annotations.ts';
import {useChartShortcut} from './DrawingTools.tsx';

export function useSharedChartZoom(initialDepth:number) {
  const [enabled,setEnabled]=useState(false);
  const [zoom,setZoom]=useState<{id:string;span:number;depth:number}>();
  const toggle=useCallback(()=>{setEnabled(value=>!value);setZoom(undefined);},[]);
  useEffect(()=>setZoom(undefined),[initialDepth]);
  function forChart(id:string):SharedChartZoom|undefined {
    if(!enabled) return undefined;
    const span=zoom?.depth===initialDepth&&zoom.id!==id?zoom.span:undefined;
    return {span,onChange:next=>setZoom({id,span:next,depth:initialDepth})};
  }
  return {enabled,toggle,forChart};
}

export function ChartZoomButton({enabled,onToggle,shortcutsEnabled}:{enabled:boolean;onToggle:()=>void;shortcutsEnabled:boolean}) {
  const hotkey=useChartShortcut('gridZoom',shortcutsEnabled,onToggle);
  return <button type="button" className="chart-zoom" aria-pressed={enabled} onClick={onToggle}
    aria-keyshortcuts={hotkey&&shortcutsEnabled?hotkeyLabel(hotkey):undefined}>
    Масштаб графиков · {enabled?'общий':'раздельный'}{hotkey&&<kbd>{hotkeyLabel(hotkey)}</kbd>}
  </button>;
}

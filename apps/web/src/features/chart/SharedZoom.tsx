import {useCallback,useMemo,useState} from 'react';
import type {SharedChartZoom} from './MarketChart.tsx';
import {hotkeyLabel} from './annotations.ts';
import {useChartShortcut} from './DrawingTools.tsx';

export function useSharedChartZoom(initialDepth:number) {
  const [enabled,setEnabled]=useState(false);
  const toggle=useCallback(()=>setEnabled(value=>!value),[]);
  // Broadcast frames directly to mounted plots. Re-rendering every card on each
  // animation frame also re-runs the screener filters and the history hooks.
  const group=useMemo(()=>{
    const listeners=new Map<string,(span:number)=>void>();
    let last:{source:string;span:number}|undefined;
    return {
      listeners,
      spanFor:(id:string)=>last?.source!==id?last?.span:undefined,
      publish(source:string,span:number){
        last={source,span};
        listeners.forEach((update,id)=>{if(id!==source)update(span);});
      },
    };
  },[enabled,initialDepth]);
  function forChart(id:string):SharedChartZoom|undefined {
    if(!enabled)return undefined;
    return {id,listeners:group.listeners,get span(){return group.spanFor(id);},onChange:span=>group.publish(id,span)};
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

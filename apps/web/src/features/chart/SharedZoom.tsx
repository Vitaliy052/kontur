import {useCallback,useEffect,useState} from 'react';
import type {SharedChartZoom} from './MarketChart.tsx';
import {hotkeyLabel} from './annotations.ts';
import {useChartZoomHotkey} from './DrawingTools.tsx';

export function useSharedChartZoom() {
  const [enabled,setEnabled]=useState(false);
  const [zoom,setZoom]=useState<{id:string;span:number}>();
  const toggle=useCallback(()=>{setEnabled(value=>!value);setZoom(undefined);},[]);
  function forChart(id:string):SharedChartZoom|undefined {
    if(!enabled) return undefined;
    return {span:zoom?.id===id?undefined:zoom?.span,onChange:span=>setZoom({id,span})};
  }
  return {enabled,toggle,forChart};
}

export function ChartZoomButton({enabled,onToggle,shortcutsEnabled}:{enabled:boolean;onToggle:()=>void;shortcutsEnabled:boolean}) {
  const hotkey=useChartZoomHotkey();
  useEffect(()=>{
    if(!hotkey||!shortcutsEnabled) return;
    function onKey(event:KeyboardEvent) {
      if(event.code!==hotkey||event.defaultPrevented||event.repeat||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey) return;
      const target=event.target;
      if(target instanceof HTMLElement&&(target.isContentEditable||target.closest('input,textarea,select'))) return;
      event.preventDefault();
      onToggle();
    }
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[hotkey,shortcutsEnabled,onToggle]);
  return <button type="button" className="chart-zoom" aria-pressed={enabled} onClick={onToggle}
    aria-keyshortcuts={hotkey&&shortcutsEnabled?hotkeyLabel(hotkey):undefined}>
    Масштаб графиков · {enabled?'общий':'раздельный'}{hotkey&&<kbd>{hotkeyLabel(hotkey)}</kbd>}
  </button>;
}

import {useLayoutEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {CardMetrics} from '../screener/CardMetrics.tsx';
import {InstrumentPlots} from './InstrumentPlots.tsx';
import {CopyTicker} from '../../components/CopyTicker.tsx';

export function ExpandedInstrument({id,chart,signal,onClose,onOpenSingle,children,initialDepth}:{
  id:string;chart?:Chart;signal?:Signal;onClose:()=>void;
  onOpenSingle?:(id:string,frame:ChartFrame,historical:boolean)=>void;
  children?:ReactNode;initialDepth?:number;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const closeButton=useRef<HTMLButtonElement>(null);
  const [historical,setHistorical]=useState(Boolean(signal));
  useLayoutEffect(()=>{
    const node=dialog.current!;
    // Let showModal focus the close button instead of opening the first metric tooltip.
    closeButton.current?.setAttribute('autofocus','');
    node.showModal();
    return ()=>node.close();
  },[]);
  const event=signal?.marketAt;
  return <dialog ref={dialog} className="expanded-instrument" aria-label="Расширенный график инструмента"
    onCancel={e=>{e.preventDefault();onClose();}}>
    <header className="expanded-instrument-head">
      <div><h2 aria-label={id.split(':')[2]+' '+(id.startsWith('binance:')?'Binance':'Bybit')}><CopyTicker symbol={id.split(':')[2]}/> <small>{id.startsWith('binance:')?'Binance':'Bybit'}</small></h2>
        <CardMetrics id={id} placement="header"/></div>
      <button ref={closeButton} type="button" onClick={onClose}>Закрыть</button>
    </header>
    {event!==undefined&&<div className="segment" role="group" aria-label="Период расширенного графика">
      <button type="button" aria-pressed={historical} onClick={()=>setHistorical(true)}>На момент события</button>
      <button type="button" aria-pressed={!historical} onClick={()=>setHistorical(false)}>Сейчас</button>
    </div>}
    <InstrumentPlots key={id} id={id} chart={chart} signal={signal} at={historical?event:undefined} initialDepth={initialDepth}
      onOpen={onOpenSingle?(id,frame)=>onOpenSingle(id,frame,historical):undefined}/>
    {children}
  </dialog>;
}

import {exchangeName} from '../../../../../packages/contracts/src/exchanges.ts';
import {useLayoutEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {CardMetrics} from '../screener/CardMetrics.tsx';
import {InstrumentPlots} from './InstrumentPlots.tsx';
import {CopyTicker} from '../../components/CopyTicker.tsx';

import {LayoutPicker} from './Layouts.tsx';
import {CoinGlassLink} from './CoinGlassLink.tsx';
import {VatagaButton} from './Vataga.tsx';
import {FavoriteButton} from '../watchlist/Favorites.tsx';

export function ExpandedInstrument({id,tradeAt,startLive,move,chart,signal,onClose,onOpenSingle,children,initialDepth}:{
  tradeAt?:number;startLive?:boolean;
  move?:(direction:number)=>void;
  id:string;chart?:Chart;signal?:Signal;onClose:()=>void;
  onOpenSingle?:(id:string,frame:ChartFrame,historical:boolean)=>void;
  children?:ReactNode;initialDepth:number;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const closeButton=useRef<HTMLButtonElement>(null);
  const [historical,setHistorical]=useState(Boolean(signal||tradeAt)&&!startLive);
  useLayoutEffect(()=>{
    const node=dialog.current!;
    // Let showModal focus the close button instead of opening the first metric tooltip.
    closeButton.current?.setAttribute('autofocus','');
    node.showModal();
    return ()=>node.close();
  },[]);
  const event=signal?.marketAt??tradeAt;
  const at=historical?event:undefined;
  return <dialog ref={dialog} className="expanded-instrument" aria-label="Расширенный график инструмента"
    onKeyDown={e=>{
      if(!move||e.altKey||e.ctrlKey||e.shiftKey||e.target instanceof HTMLInputElement||e.target instanceof HTMLSelectElement)return;
      if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();move(e.key==='ArrowRight'?1:-1);}
    }}
    onCancel={e=>{e.preventDefault();onClose();}}>
    <header className="expanded-instrument-head">
      <div><h2 aria-label={id.split(':')[2]+' '+(exchangeName(id))}><CopyTicker symbol={id.split(':')[2]}/> <small>{exchangeName(id)}</small></h2>
        <CardMetrics id={id} placement="header"/></div>
      {move&&<div className="segment"><button aria-label="Предыдущая монета" onClick={()=>move(-1)}>‹</button><button aria-label="Следующая монета" onClick={()=>move(1)}>›</button></div>}
      <LayoutPicker/>
      <FavoriteButton id={id}/>
      <VatagaButton id={id}/>
      <CoinGlassLink id={id}/>
      <button ref={closeButton} type="button" onClick={onClose}>Закрыть</button>
    </header>
    {event!==undefined&&<div className="segment" role="group" aria-label="Период расширенного графика">
      <button type="button" aria-pressed={historical} onClick={()=>setHistorical(true)}>На момент события</button>
      <button type="button" aria-pressed={!historical} onClick={()=>setHistorical(false)}>Сейчас</button>
    </div>}
    <InstrumentPlots key={id} id={id} chart={chart} signal={signal} at={at} initialDepth={initialDepth}
      onOpen={onOpenSingle?(id,frame)=>onOpenSingle(id,frame,historical):undefined}/>
    {children}
  </dialog>;
}

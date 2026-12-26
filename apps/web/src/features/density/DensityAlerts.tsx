import {useEffect,useState} from 'react';
import {shortAmount,useDensities} from './feed.tsx';
import type {DensityLevel} from '../../../../../packages/contracts/src/density.ts';

export function DensityCount(){
  const {feed}=useDensities();
  const count=feed?.levels.length??0;
  return count?<b className="density-count" title={'Подтверждённых плотностей · '+count}>{count}</b>:null;
}

function Toast({row}:{row:DensityLevel}){
  const {signals,config}=useDensities();
  const [hover,setHover]=useState(false),[focus,setFocus]=useState(false);
  const dismiss=signals?.dismiss;
  useEffect(()=>{
    if(hover||focus||!dismiss)return;
    const timer=setTimeout(()=>dismiss(row.id),config.arrivalSec*1000);
    return ()=>clearTimeout(timer);
  },[row.id,config.arrivalSec,hover,focus,dismiss]);
  const symbol=row.instrument.split(':')[2],bid=row.side==='bid';
  return <button type="button" className="signal-toast density-toast" data-signal-color={bid?'mint':'amber'}
    onMouseEnter={()=>setHover(true)} onMouseLeave={()=>setHover(false)} onFocus={()=>setFocus(true)} onBlur={()=>setFocus(false)}
    onClick={()=>{dismiss?.(row.id);signals?.open(row);}}>
    <span className="signal-toast-icon" aria-hidden="true">{bid?'↑':'↓'}</span>
    <span className="signal-toast-copy"><strong>{symbol} <span>{shortAmount.format(row.amount)} USDT</span></strong>
      <span>Плотность · {bid?'Покупка':'Продажа'} · {row.price}</span></span>
    <span className="signal-toast-arrow" aria-hidden="true">↗</span>
  </button>;
}

export function DensityNotifications(){
  const {signals,feed}=useDensities();
  return signals?.ids.slice(0,3).map(id=>{
    const row=feed?.levels.find(l=>l.id===id);
    return row?<Toast key={id} row={row}/>:null;
  });
}

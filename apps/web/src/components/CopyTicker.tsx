import {useEffect,useRef,useState} from 'react';
import type {ButtonHTMLAttributes,ReactNode} from 'react';
import './copy-ticker.css';

export function CopyTicker({symbol,children,className='ticker',...props}:{symbol:string;children?:ReactNode}&Omit<ButtonHTMLAttributes<HTMLButtonElement>,'onClick'>) {
  const [status,setStatus]=useState('');
  const timer=useRef<ReturnType<typeof setTimeout>>(undefined);
  const attempt=useRef(0);
  useEffect(()=>()=>{attempt.current++;clearTimeout(timer.current);},[]);
  async function copy(){
    const revision=++attempt.current;
    let message:string;
    try {await navigator.clipboard.writeText(symbol);message='Скопирован '+symbol;}
    catch {message='Не удалось скопировать '+symbol;}
    if(revision!==attempt.current)return;
    setStatus(message);clearTimeout(timer.current);
    timer.current=setTimeout(()=>setStatus(''),2000);
  }
  return <span className="copy-ticker-control">
    <button {...props} type="button" className={className} data-tooltip="Копировать тикер" aria-label={'Копировать '+symbol}
      onClick={event=>{event.stopPropagation();void copy();}}>{children??symbol}</button>
    {status&&<span className="copy-ticker-feedback" role="status">{status}</span>}
  </span>;
}

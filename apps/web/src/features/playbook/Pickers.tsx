import {useCallback,useEffect,useRef,useState} from 'react';
import {exchangeName} from '../../../../../packages/contracts/src/exchanges.ts';
import type {Instrument} from '../../../../../packages/contracts/src/market.ts';
import {normalizeSymbolQuery} from '../../../../../packages/contracts/src/symbols.ts';
import {Icon} from '../../components/Icon.tsx';
import {api} from '../../api.ts';
import {calendarCells,listingDayKey,shiftListingMonth} from '../listings/listing-agenda.ts';
import {clockFor,dateLabel} from './timeline.ts';

function useDismiss(close:()=>void){
  const ref=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    function outside(e:Event){if(!ref.current?.contains(e.target as Node))close()}
    function escape(e:KeyboardEvent){if(e.key==='Escape')close()}
    document.addEventListener('pointerdown',outside);
    document.addEventListener('focusin',outside);
    document.addEventListener('keydown',escape);
    return ()=>{
      document.removeEventListener('pointerdown',outside);
      document.removeEventListener('focusin',outside);
      document.removeEventListener('keydown',escape);
    };
  },[close]);
  return ref;
}

type Match={value:Instrument;status:string};
export function InstrumentPicker({id,select,pause}:{id:string;select:(id:string)=>void;pause:()=>void}){
  const [query,setQuery]=useState<string>();
  const [rows,setRows]=useState<Instrument[]>([]);
  const [status,setStatus]=useState('');
  const [index,setIndex]=useState(0);
  const input=useRef<HTMLInputElement>(null);
  const pending=useRef(false);
  const ref=useDismiss(useCallback(()=>setQuery(undefined),[]));
  const symbol=id.split(':')[2];
  function search(q:string){
    pause();pending.current=false;
    if(q===query)return;
    setRows([]);setQuery(q);setIndex(0);setStatus('Ищу инструмент…');
  }
  useEffect(()=>{
    if(query===undefined)return;
    const controller=new AbortController(),signal=controller.signal;
    const timer=setTimeout(()=>{
      api<Match[]>('instruments?q='+encodeURIComponent(query),{signal}).then(matches=>{
        if(signal.aborted)return;
        const rank=(r:Instrument)=>Number(r.symbol!==query&&r.symbol!==query+'USDT')*2+Number(r.exchange!==id.split(':')[0]);
        const found=matches.filter(m=>m.status==='trading'||m.status==='Наблюдение').map(m=>m.value)
          .sort((a,b)=>rank(a)-rank(b)).slice(0,7);
        if(pending.current&&found.length){
          pending.current=false;
          select(found[0].id);setQuery(undefined);input.current?.blur();
          return;
        }
        setRows(found);setStatus(found.length?'':'Инструмент не найден');
      }).catch(()=>{if(!signal.aborted)setStatus('Каталог недоступен')});
    },120);
    return ()=>{clearTimeout(timer);controller.abort()};
  },[query,id]);
  function choose(i:number){
    if(!rows[i])return;
    select(rows[i].id);setQuery(undefined);input.current?.blur();
  }
  return <div ref={ref} className="pb-search">
    <Icon name="search"/>
    <input ref={input} aria-label="Инструмент плэйбука" autoComplete="off" spellCheck={false} placeholder={symbol}
      value={query??symbol} onFocus={()=>search('')} onClick={()=>{if(query===undefined)search('')}}
      onChange={e=>search(normalizeSymbolQuery(e.target.value))}
      onKeyDown={e=>{
        if(e.key==='Enter'){e.preventDefault();if(rows.length)choose(index);else pending.current=true}
        if(e.key==='Escape')e.currentTarget.blur();
        if(rows.length&&['ArrowDown','ArrowUp'].includes(e.key)){
          e.preventDefault();setIndex((index+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length);
        }
      }}/>
    <span>{exchangeName(id)}</span>
    {query!==undefined&&<div className="pb-popup pb-results">
      {status&&<p role="status">{status}</p>}
      {rows.map((r,i)=><button key={r.id} className={index===i?'active':''} onClick={()=>choose(i)}>
        {r.symbol}<span>{exchangeName(r.id)}</span>
      </button>)}
    </div>}
  </div>;
}

const monthLabel=new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'});
const first='2019-09-01';
export function Calendar({at,jump,pause,seconds}:{at:number;jump:(time:number)=>void;pause:()=>void;seconds:boolean}){
  const clock=clockFor(seconds?1000:60000);
  const [open,setOpen]=useState(false);
  const [day,setDay]=useState('');
  const [month,setMonth]=useState('');
  const [time,setTime]=useState('');
  const ref=useDismiss(useCallback(()=>setOpen(false),[]));
  const today=listingDayKey(Date.now());
  const target=Date.parse(day+'T'+time+(time.length===5?':00':'')+'+03:00');
  const valid=/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time)&&target<=Date.now();
  function pick(key:string){setDay(key);setMonth(key.slice(0,7))}
  return <div ref={ref} className="pb-calendar">
    <button className="pb-date" aria-expanded={open} aria-label="Дата и время" onClick={()=>{
      pause();pick(listingDayKey(at));setTime(clock.format(at));setOpen(!open);
    }}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v5m8-5v5M7 14h2m2 0h2m2 0h2M7 17h2m2 0h2"/>
      </svg>{dateLabel.format(at).replace(' г.','')}
    </button>
    {open&&<form className="pb-popup pb-month" aria-label="Выбор даты и времени" onSubmit={e=>{
      e.preventDefault();if(valid){setOpen(false);jump(target)}
    }}>
      <div className="pb-row">
        <button type="button" aria-label="Предыдущий месяц" disabled={month<=first.slice(0,7)} onClick={()=>setMonth(shiftListingMonth(month,-1))}><Icon name="left"/></button>
        <strong>{monthLabel.format(new Date(month+'-01T12:00Z')).replace(' г.','')}</strong>
        <button type="button" aria-label="Следующий месяц" disabled={month>=today.slice(0,7)} onClick={()=>setMonth(shiftListingMonth(month,1))}><Icon name="left"/></button>
      </div>
      <div className="pb-days">
        {['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d=><span key={d}>{d}</span>)}
        {calendarCells(month).map(c=><button type="button" key={c.key} aria-label={c.key} aria-pressed={day===c.key}
          disabled={c.key>today||c.key<first} className={c.inMonth?'':'pb-other'} onClick={()=>pick(c.key)}>{c.day}</button>)}
      </div>
      <div className="pb-row pb-when">
        <button type="button" onClick={()=>{pick(today);setTime(clock.format(Date.now()))}}>Сегодня</button>
        <label><input aria-label="Время МСК" maxLength={seconds?8:5} value={time} onFocus={e=>e.target.select()}
          onChange={e=>setTime(e.target.value.replace(/[^0-9:]/g,'').replace(/^(\d\d)(\d)/,'$1:$2')
            .replace(/^(\d\d:\d\d)(\d)/,'$1:$2').slice(0,seconds?8:5))}/> МСК</label>
      </div>
      <button className="pb-submit" disabled={!valid}>{valid?'Перейти':target>Date.now()?'Время ещё не наступило':seconds?'Введите время ЧЧ:ММ:СС':'Введите время ЧЧ:ММ'}</button>
    </form>}
  </div>;
}

import {useCallback,useEffect,useRef,useState,useId} from 'react';
import type {ReactNode} from 'react';
import type {Listing,ListingCalendar} from '../../../../server/src/listings/store.ts';
import type {ListingExchange,ListingMarket} from '../../../../server/src/listings/normalize.ts';
import './listings.css';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import {SelectMenu} from '../../components/SelectMenu.tsx';
import {ListingDateCalendar} from './ListingCalendar.tsx';
import {listingExchanges,listingExchangeLabels} from '../../../../server/src/listings/venues.ts';
import {ListingMarketInfo} from './ListingMarketInfo.tsx';
import {listingCountdown,listingDayKey,listingDisplayStatus,compareListingDayEvents} from './listing-agenda.ts';

const timeZone='Europe/Moscow';
const days=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone});
const archiveDays=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone});
const dates=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',timeZone});
const archiveDates=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone});
const times=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone});
const when=(at:number|null,withYear=false)=>at===null?'—':`${(withYear?archiveDates:dates).format(at)} · ${times.format(at)} МСК`;
const exchangeLabel=listingExchangeLabels;
const marketLabel={spot:'Спот',perpetual:'Фьючерсы'};
const statusLabel={announced:'Запланирован',postponed:'Перенесён',cancelled:'Отменён',launched:'Торги открыты'};

function dayGroups(items:Listing[],archive:boolean) {
  const groups=new Map<string,{heading:string;rows:Listing[]}>();
  const undated:Listing[]=[];
  for(const item of items) {
    if(item.startsAt===null) {
      undated.push(item);
      continue;
    }
    const key=archiveDays.format(item.startsAt);
    let group=groups.get(key);
    if(!group) {
      const day=archive?key:days.format(item.startsAt);
      group={heading:day.charAt(0).toUpperCase()+day.slice(1),rows:[]};
      groups.set(key,group);
    }
    group.rows.push(item);
  }
  if(undated.length) groups.set('undated',{heading:'Без точного времени',rows:undated});
  return groups;
}

function ListingDetails({item,archive,now,children}:{item:Listing;archive:boolean;now:number;children:ReactNode}) {
  const headingId=useId();
  const exchange=exchangeLabel[item.exchange];
  return <article className="listing-box listing-info" aria-labelledby={headingId}>
    <header>
      <span className="listing-exchange" data-exchange={item.exchange}>{exchange}</span>
      <h2 id={headingId} aria-label={item.symbol}><CopyTicker symbol={item.symbol}/></h2>
      <p>{marketLabel[item.market]} · <span className="listing-status" data-status={listingDisplayStatus(item,now)}>{statusLabel[listingDisplayStatus(item,now)]}</span></p>
    </header>
    <div className="listing-detail-countdown" data-status={item.status}><small>{item.startsAt!==null&&item.startsAt>now&&['announced','postponed'].includes(item.status)?'До начала торгов':'Статус события'}</small><strong>{listingCountdown(item,now)}</strong></div>
    <dl>
      <div><dt>Старт торгов</dt><dd>{item.status==='cancelled'?'Отменён':item.startsAt===null?'Уточняется':when(item.startsAt,archive)}</dd></div>

      {item.depositsAt!==null&&<div><dt>Депозиты</dt><dd>{when(item.depositsAt,archive)}</dd></div>}
    </dl>
    {children}
  </article>;
}


function ListingEventDialog({children,onClose,label='Выбранный листинг'}:{children:ReactNode;onClose:()=>void;label?:string}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const node=dialog.current;if(node&&!node.open)node.showModal();return ()=>{node?.close();};},[]);
  return <dialog ref={dialog} className="listing-event-dialog" aria-label={label} onClose={onClose}
    onClick={event=>{if(event.target===event.currentTarget)onClose();}}>
    <div className="listing-dialog-content"><button className="listing-dialog-close" onClick={onClose} aria-label="Закрыть листинг" data-tooltip="Закрыть">×</button>{children}</div>
  </dialog>;
}

async function request<T>(url:string,options?:RequestInit):Promise<T> {
  const response=await fetch(url,options);
  if(!response.ok) {
    const body=await response.json().catch(()=>null);
    throw Error(body?.error??'Календарь временно недоступен');
  }
  return response.json();
}

export function Listings() {
  const [result,setResult]=useState<{query:string;data?:ListingCalendar;error?:string}|null>(null);
  const [refresh,setRefresh]=useState(0);
  const [period,setPeriod]=useState<'all'|'upcoming'|'archive'>('all');
  const archive=period==='archive';
  const [dayListOpen,setDayListOpen]=useState(false);
  const [market,setMarket]=useState<ListingMarket|'all'>('all');
  const [exchange,setExchange]=useState<ListingExchange|'all'>('all');
  const [selectedId,setSelectedId]=useState<string|null>(null);
  const [search,setSearch]=useState('');
  const [now,setNow]=useState(Date.now);
  const [month,setMonth]=useState<string|null>(()=>listingDayKey(Date.now()).slice(0,7));
  const [undated,setUndated]=useState(false);
  const [detailsOpen,setDetailsOpen]=useState(false);
  const [day,setDay]=useState<string|null>(()=>listingDayKey(Date.now()));
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),15_000);return ()=>clearInterval(timer);},[]);
  const params=new URLSearchParams({month:month??listingDayKey(now).slice(0,7)});
  if(exchange!=='all') params.set('exchange',exchange);
  if(market!=='all') params.set('market',market);
  const query=params.toString();
  const current=result?.query===query?result:null;
  const data=current?.data;
  const load=useCallback(async(signal:AbortSignal)=>{
    try {
      const data=await request<ListingCalendar>('/api/listings?'+query,{signal});
      if(!signal.aborted) setResult({query,data});
    } catch(e) {
      if(!signal.aborted) setResult(previous=>({query,data:previous?.query===query?previous.data:undefined,
        error:e instanceof Error?e.message:'Календарь временно недоступен'}));
    }
  },[query]);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function poll() {
      await load(controller.signal);
      if(!controller.signal.aborted) timer=setTimeout(()=>void poll(),60_000);
    }
    void poll();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[load,refresh]);
  function reload() {
    setNow(Date.now());
    setRefresh(value=>value+1);
  }
  function select(id:string) {
    const item=items.find(item=>item.id===id);if(!item)return;
    setSelectedId(id);setUndated(item.startsAt===null);setDay(item.startsAt===null?null:listingDayKey(item.startsAt));
    if(item.startsAt!==null)setMonth(listingDayKey(item.startsAt).slice(0,7));
    setDetailsOpen(window.matchMedia('(max-width:860px)').matches);
  }
  function chooseDay(value:string) {setDay(value);setUndated(false);setSelectedId(null);setDetailsOpen(false);setMonth(value.slice(0,7));}
  function browseMonth(value:string) {setMonth(value);setDay(value+'-01');setUndated(false);setSelectedId(null);setDetailsOpen(false);}
  function clearDay() {setDay(null);setUndated(false);setSelectedId(null);setDetailsOpen(false);}

  function mode(value:typeof period) {setPeriod(value);setDay(null);setSelectedId(null);setUndated(false);setDetailsOpen(false);}
  function reset() {setSearch('');setMarket('all');setExchange('all');setDay(listingDayKey(Date.now()));setSelectedId(null);setUndated(false);setMonth(listingDayKey(Date.now()).slice(0,7));setDetailsOpen(false);}
  const items=(period==='all'?[...(data?.upcoming??[]),...(data?.archive??[])]:((archive?data?.archive:data?.upcoming)??[])).filter(item=>item.startsAt!==null||['announced','postponed'].includes(item.status)).filter(item=>!search.trim()||item.symbol.toLowerCase().includes(search.trim().toLowerCase()))
    .toSorted((a,b)=>a.startsAt===null?b.startsAt===null?a.symbol.localeCompare(b.symbol):1:b.startsAt===null?-1:archive?b.startsAt-a.startsAt:a.startsAt-b.startsAt);
  const visible=items.filter(item=>undated?item.startsAt===null:day===null||item.startsAt!==null&&listingDayKey(item.startsAt)===day);
  if(day!==null||undated)visible.sort(compareListingDayEvents);
  const selected=selectedId!==null?items.find(item=>item.id===selectedId):(day===null&&!undated?visible.find(item=>item.startsAt!==null&&item.startsAt>=now&&['announced','postponed'].includes(item.status)):undefined)??visible[0];
  const activeDay=undated?null:day??(selected?.startsAt!=null?listingDayKey(selected.startsAt):null);
  const showUndated=undated||activeDay===null&&selected?.startsAt===null;
  const dayItems=items.filter(item=>showUndated?item.startsAt===null:activeDay!==null&&item.startsAt!==null&&listingDayKey(item.startsAt)===activeDay).toSorted(compareListingDayEvents);
  const calendarMonth=month??activeDay?.slice(0,7)??listingDayKey(now).slice(0,7);
  useEffect(()=>{
    const item=items.find(item=>item.id===selectedId);if(!item){if(data&&selectedId)setDetailsOpen(false);return;}
    const key=item.startsAt===null?null:listingDayKey(item.startsAt);
    setDay(key);setUndated(key===null);if(key!==null)setMonth(key.slice(0,7));
  },[selectedId,data]);
  useEffect(()=>{
    const media=window.matchMedia('(max-width:860px)');const close=()=>{if(!media.matches)setDetailsOpen(false);};
    media.addEventListener('change',close);return ()=>media.removeEventListener('change',close);
  },[]);
  const emptyMessage=archive?'В архиве пока нет листингов.':exchange!=='all'||market!=='all'?
    'Листингов по этим фильтрам пока нет.':period==='all'?'Листингов пока нет.':data?.bybit.state==='available'?
      'Предстоящих листингов пока нет.':'Сохранённых предстоящих листингов пока нет.';
  const selectedDetails=selected?<ListingDetails item={selected} archive={archive} now={now}><ListingMarketInfo item={selected}/></ListingDetails>:null;
  return <section className="listing-page" aria-labelledby="listings-title">
    <div className="listing-head">
      <div><h1 id="listings-title">{archive?'Архив листингов':'Календарь листингов'}</h1><p>{archive?'Архив листингов':'Открытие торгов на биржах · время МСК'}</p></div>
      <div className="listing-actions"><button onClick={reload}>Обновить</button></div>
    </div>
    {current?.error&&<p className="error" role="alert">{current.error}</p>}
        <div className="listing-filters">
          <input type="search" aria-label="Поиск монеты" placeholder="Поиск монеты" value={search} onChange={e=>{setSearch(e.target.value);clearDay();}}/>
          <div className="listing-mode" role="group" aria-label="Период">
            <button aria-pressed={period==='all'} onClick={()=>mode('all')}>Все события</button><button aria-pressed={period==='upcoming'} onClick={()=>mode('upcoming')}>Предстоящие</button><button aria-pressed={archive} onClick={()=>mode('archive')}>Архив</button>
          </div>
          <SelectMenu label="Рынок" value={market} options={[{value:"all",label:"Все рынки"},{value:"spot",label:"Спот"},{value:"perpetual",label:"Фьючерсы"}]} onChange={value=>{setMarket(value);clearDay();}}/>
          <SelectMenu label="Биржа" value={exchange} options={[{value:"all",label:"Все биржи"},...listingExchanges.map(value=>({value,label:exchangeLabel[value]}))]} onChange={value=>{setExchange(value);clearDay();}}/>
          {(search||market!=='all'||exchange!=='all'||day||undated)&&<button className="listing-text-button" onClick={reset}>Сбросить фильтры</button>}
        </div>
    <div className="listing-layout">
      <section className="listing-main" aria-label="Календарь листингов" aria-busy={!current}>
        <ListingDateCalendar items={items} month={calendarMonth} onMonth={browseMonth} day={activeDay} onDay={chooseDay} selectedId={selected?.id} onSelect={select} onMore={value=>{chooseDay(value);setDayListOpen(true);}} now={now} archive={period==='upcoming'?false:period}/>
        {items.some(item=>item.startsAt===null)&&<div className="listing-undated-bar"><div><strong>Без точного времени · {items.filter(item=>item.startsAt===null).length}</strong><span>Время уточняется по официальному анонсу</span></div>
          <button aria-label="Без точного времени" aria-pressed={showUndated} onClick={()=>{setUndated(true);setDay(null);setSelectedId(null);setDetailsOpen(false);}}>Посмотреть без точного времени</button></div>}
        {(day||undated)&&<div className="listing-selection-bar"><span>{showUndated?'Без точного времени':activeDay?dates.format(Date.parse(activeDay+'T12:00:00Z')):''}</span><button className="listing-text-button" onClick={clearDay}>Все даты</button></div>}
        {!current&&<p className="listing-empty" role="status">Загрузка календаря…</p>}
        {current&&!items.length&&<div className="listing-empty" role="status">
          <p>{data?(search?'По запросу ничего не найдено.':emptyMessage):'Не удалось загрузить календарь.'}</p>
        </div>}
        <div className="listing-mobile-events listing-box">{[...dayGroups(dayItems,archive)].map(([day,{heading,rows}])=><div className="listing-day-group" key={day}>
          <h2 className="listing-day">{heading}</h2>
          {rows.map(item=><div className="listing-row-wrap" key={item.id}><button className="listing-row" aria-label={'Открыть листинг '+item.symbol} aria-pressed={item.id===selected?.id} onClick={()=>select(item.id)}>
            <span className="listing-row-time"><strong>{item.startsAt===null?'—':times.format(item.startsAt)}</strong>
              <small>{item.startsAt===null?'Ожидается':'МСК'}</small></span>
            <span className="listing-pair"><strong>{item.symbol}</strong>
              <small><span className="listing-exchange" data-exchange={item.exchange}>{exchangeLabel[item.exchange]}</span>{marketLabel[item.market]}</small>
            </span>
            <span className="listing-status" data-status={item.startsAt===null&&item.status==='announced'?'pending':item.status}>
              {listingCountdown(item,now)}{item.status==='postponed'&&<small>Перенесён</small>}
            </span>
            <span className="listing-arrow" aria-hidden="true">›</span>
          </button><span className="listing-row-copy"><CopyTicker symbol={item.symbol}/></span></div>)}
        </div>)}
        {current&&dayItems.length===0&&<p className="listing-empty">На выбранный день листингов нет.</p>}</div>
      </section>
      <aside className="listing-sidebar" aria-label="Календарь и источники">
        <section className="listing-details-pane" aria-label="Подробности листинга">
          {selected?selectedDetails:<div className="listing-box listing-empty"><p>{data&&day?'На выбранный день листингов нет.':'Выберите событие в календаре.'}</p></div>}
        </section>
        <section className="listing-box listing-day-events" aria-label="События выбранного дня">
          <h2>{showUndated?'Без точного времени':activeDay?when(Date.parse(activeDay+'T12:00:00Z'),archive).split(' · ')[0]:'События дня'} <span>· {dayItems.length}</span></h2>
          {dayItems.map(item=><button key={item.id} aria-label={'Выбрать листинг '+item.symbol} aria-pressed={item.id===selected?.id} onClick={()=>select(item.id)}>
            <span><strong>{item.symbol}</strong><small>{exchangeLabel[item.exchange]} · {marketLabel[item.market]}{item.status==='postponed'?' · Перенесён':item.status==='cancelled'?' · Отменён':''}</small></span><time>{item.startsAt===null?'—':times.format(item.startsAt)}</time>
          </button>)}
        </section>
      </aside>
    </div>
    {dayListOpen&&<ListingEventDialog label={'Листинги за '+(activeDay?dates.format(Date.parse(activeDay+'T12:00:00Z')):'день')} onClose={()=>setDayListOpen(false)}><section className="listing-day-events"><h2>Все листинги дня · {dayItems.length}</h2>{dayItems.map(item=><button key={item.id} aria-label={'Выбрать листинг '+item.symbol} onClick={()=>{setDayListOpen(false);select(item.id);}}><span><strong>{item.symbol}</strong><small>{exchangeLabel[item.exchange]} · {marketLabel[item.market]}</small></span><time>{item.startsAt===null?'—':times.format(item.startsAt)}</time></button>)}</section></ListingEventDialog>}
    {detailsOpen&&selected&&<ListingEventDialog onClose={()=>setDetailsOpen(false)}>{selectedDetails}</ListingEventDialog>}
  </section>;
}

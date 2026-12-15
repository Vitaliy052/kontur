import type {Listing} from '../../../../../packages/contracts/src/listings.ts';
import {exchangeNames as listingExchangeLabels} from '../../../../../packages/contracts/src/exchanges.ts';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import {calendarCells,compareListingDayEvents,listingDayKey,shiftListingMonth} from './listing-agenda.ts';

const monthFormat=new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'});
const dayFormat=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
const timeFormat=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
const date=(key:string)=>new Date(key+'T12:00:00Z');

export function ListingDateCalendar({items,month,onMonth,day,onDay,selectedId,onSelect,onMore,now,archive}:{items:Listing[];month:string;
  onMonth:(month:string)=>void;day:string|null;onDay:(day:string)=>void;selectedId?:string;onSelect:(id:string)=>void;onMore:(day:string)=>void;now:number;archive:false|'all'|'archive'}) {
  const today=listingDayKey(now),groups=new Map<string,Listing[]>();
  for(const item of items)if(item.startsAt!==null){const key=listingDayKey(item.startsAt);groups.set(key,[...(groups.get(key)??[]),item]);}
  for(const rows of groups.values())rows.sort(compareListingDayEvents);
  const caption=monthFormat.format(date(month+'-01')).replace(' г.','');
  return <section className="listing-box listing-calendar listing-calendar-B" aria-label="Выбор даты листинга">
    <div className="listing-calendar-head">
      <button type="button" className="listing-calendar-arrow" aria-label="Предыдущий месяц" onClick={()=>onMonth(shiftListingMonth(month,-1))}>‹</button>
      <span className="listing-calendar-month">{caption.charAt(0).toUpperCase()+caption.slice(1)}</span>
      <button type="button" className="listing-calendar-arrow" aria-label="Следующий месяц" onClick={()=>onMonth(shiftListingMonth(month,1))}>›</button>
      <button type="button" className="listing-today" onClick={()=>{onMonth(today.slice(0,7));onDay(today);}}>Сегодня</button>
    </div>
    <div className="listing-month-grid"><div className="listing-weekdays">{['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(label=><span key={label}>{label}</span>)}</div>
      <div className="listing-dates">{calendarCells(month).map(cell=>{
        const events=groups.get(cell.key)??[];
        return <div key={cell.key} className={'listing-day-cell'+(!cell.inMonth?' is-other':'')+(cell.key===today?' is-today':'')+(cell.key===day?' is-selected':'')}
          onClick={event=>{if(event.target===event.currentTarget)onDay(cell.key);}}>
          <button type="button" className="listing-date" aria-label={dayFormat.format(date(cell.key))+(events.length?`, событий: ${events.length}`:'')}
            aria-pressed={day===cell.key} aria-current={cell.key===today?'date':undefined} onClick={()=>onDay(cell.key)}>
            <strong>{cell.day}</strong><span className="listing-cell-total" aria-hidden="true">{events.length||''}</span>
            <span className="listing-date-count" aria-hidden="true">{events.length?'•'.repeat(Math.min(events.length,3)):'\u00a0'}</span>
          </button>
          <div className="listing-month-events">{events.slice(0,3).map(item=><div key={item.id} data-status={item.status}
            className={'listing-month-event'+(item.startsAt!<=now||item.status==='cancelled'||item.status==='launched'?' is-past':'')+(selectedId===item.id?' is-selected':'')}>
            <button type="button" className="listing-month-event-open" aria-label={'Открыть листинг '+item.symbol} aria-pressed={selectedId===item.id} onClick={()=>onSelect(item.id)}>
              <strong>{item.symbol}</strong><time>{timeFormat.format(item.startsAt!)}</time>
              <small><span data-exchange={item.exchange}>{listingExchangeLabels[item.exchange]}</span> · {item.market==='spot'?'Спот':'Фьючерсы'}</small>
              {(item.status==='postponed'||item.status==='cancelled')&&<small className="listing-cell-status">{item.status==='postponed'?'Перенесён':'Отменён'}</small>}
            </button><span className="listing-month-event-copy"><CopyTicker symbol={item.symbol}/></span>
          </div>)}{events.length>3&&<button type="button" className="listing-more-events" aria-label={'Ещё '+(events.length-3)+' событий, '+dayFormat.format(date(cell.key))} onClick={()=>onMore(cell.key)}><span>Ещё {events.length-3}</span><span aria-hidden="true">›</span></button>}</div>
        </div>;
      })}</div></div>
    <p className="listing-calendar-note">Время торгов — МСК. Состоявшиеся события приглушены.</p>
  </section>;
}

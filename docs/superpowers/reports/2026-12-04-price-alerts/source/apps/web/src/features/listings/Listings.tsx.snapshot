import {useCallback,useEffect,useRef,useState} from 'react';
import type {FormEvent,ReactNode} from 'react';
import type {Listing,ListingCalendar} from '../../../../server/src/listings/store.ts';
import type {ListingExchange,ListingMarket,ListingStatus} from '../../../../server/src/listings/normalize.ts';
import './listings.css';
import {CopyTicker} from '../../components/CopyTicker.tsx';

const utc=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'});
const timeZone='Europe/Moscow';
const days=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone});
const archiveDays=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone});
const dates=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',timeZone});
const archiveDates=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone});
const times=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone});
const when=(at:number|null,withYear=false)=>at===null?'—':`${(withYear?archiveDates:dates).format(at)} · ${times.format(at)} МСК`;
const exchangeLabel={binance:'Binance',bybit:'Bybit'};
const marketLabel={spot:'Спот',perpetual:'Фьючерсы'};
const statusLabel={announced:'Запланирован',postponed:'Перенесён',cancelled:'Отменён',launched:'Торги открыты'};
const sourceLabel={available:'Синхронизация работает',partial:'Часть статей недоступна',unavailable:'Источник недоступен',waiting:'Ожидается синхронизация'};
const announcements={binance:'https://www.binance.com/en/support/announcement/list/48',bybit:'https://announcements.bybit.com/en-US/'};
const dateValue=(time:number|null|undefined)=>time==null?'':new Date(time).toISOString().slice(0,19);
const parseDate=(value:string)=>value?Date.parse(value+'Z'):null;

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

function ListingDetails({item,archive,children}:{item:Listing;archive:boolean;children:ReactNode}) {
  const exchange=exchangeLabel[item.exchange];
  return <article className="listing-box listing-info" aria-labelledby="selected-listing">
    <header>
      <span className="listing-exchange" data-exchange={item.exchange}>{exchange}</span>
      <h2 id="selected-listing" aria-label={item.symbol}><CopyTicker symbol={item.symbol}/></h2>
      <p>{marketLabel[item.market]}</p>
    </header>
    <dl>
      <div><dt>Старт торгов</dt><dd>{item.status==='cancelled'?'Отменён':item.startsAt===null?'Уточняется':when(item.startsAt,archive)}</dd></div>
      <div><dt>Источник записи</dt><dd>{item.source==='manual'?'Ручной ввод':'Лента анонсов'}</dd></div>
      {item.depositsAt!==null&&<div><dt>Депозиты</dt><dd>{when(item.depositsAt,archive)}</dd></div>}
    </dl>
    <div className="listing-source-note">
      <p>{item.title}</p>
      {item.startsAt===null&&item.status==='announced'&&<p>Время уточняется по официальному анонсу.</p>}
    </div>
    <a href={item.url} target="_blank" rel="noopener noreferrer">Анонс {exchange} <span aria-hidden="true">↗</span></a>
    {children}
  </article>;
}

type Draft={
  id?:string;version?:number;exchange:ListingExchange;market:ListingMarket;symbol:string;status:ListingStatus;
  title:string;url:string;publishTime:string;depositsAt:string;startsAt:string;
};
const blank:Draft={exchange:'binance',market:'spot',symbol:'',status:'announced',title:'',url:'',publishTime:'',depositsAt:'',startsAt:''};
const fromListing=(item:Listing):Draft=>({...item,publishTime:dateValue(item.publishTime),depositsAt:dateValue(item.depositsAt),startsAt:dateValue(item.startsAt)});

async function request<T>(url:string,options?:RequestInit):Promise<T> {
  const response=await fetch(url,options);
  if(!response.ok) {
    const body=await response.json().catch(()=>null);
    throw Error(body?.error??'Календарь временно недоступен');
  }
  return response.json();
}

export function Listings({csrf}:{csrf:string}) {
  const [result,setResult]=useState<{query:string;data?:ListingCalendar;error?:string}|null>(null);
  const [refresh,setRefresh]=useState(0);
  const [actionError,setActionError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [archive,setArchive]=useState(false);
  const [offset,setOffset]=useState(0);
  const [market,setMarket]=useState<ListingMarket|'all'>('all');
  const [exchange,setExchange]=useState<ListingExchange|'all'>('all');
  const [selectedId,setSelectedId]=useState<string|null>(null);
  const [draft,setDraft]=useState<Draft|null>(null);
  const [formError,setFormError]=useState('');
  const [history,setHistory]=useState<{id:string;previous:Listing[]}|null>(null);
  const [historyPending,setHistoryPending]=useState<string|null>(null);
  const [historyError,setHistoryError]=useState<{id:string;message:string}|null>(null);
  const form=useRef<HTMLFormElement>(null);
  const details=useRef<HTMLElement>(null);
  const params=new URLSearchParams({archiveOffset:String(offset)});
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
  useEffect(()=>{
    if(!draft||!form.current) return;
    // Move focus only after opening the editor or selecting a different listing.
    form.current.querySelector<HTMLElement>('#listing-symbol')?.focus();
  },[draft?.id,draft!==null]);

  function edit(next:Draft) {
    setFormError('');
    setNotice('');
    setDraft(next);
  }
  function reload() {
    setActionError('');
    setRefresh(value=>value+1);
  }
  function select(id:string) {
    setSelectedId(id);
    const sidebar=details.current;
    if(!sidebar||!window.matchMedia('(max-width:860px)').matches) return;
    sidebar.focus({preventScroll:true});
    const headerBottom=document.querySelector('.top')?.getBoundingClientRect().bottom??0;
    window.scrollBy({top:sidebar.getBoundingClientRect().top-headerBottom-12});
  }
  function update<K extends keyof Draft>(key:K,value:Draft[K]) {
    setDraft(current=>current?{...current,[key]:value}:null);
  }
  async function save(event:FormEvent) {
    event.preventDefault();
    if(!draft||busy) return;
    setBusy(true);setFormError('');
    const {id,version,exchange,market,symbol,status,title,url,publishTime,depositsAt,startsAt}=draft;
    const body={version,exchange,market,symbol,status,title,url,publishTime:parseDate(publishTime),
      depositsAt:parseDate(depositsAt),startsAt:parseDate(startsAt)};
    try {
      const saved=await request<Listing>(id?'/api/listings/'+id:'/api/listings',{
        method:id?'PATCH':'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(body),
      });
      setDraft(null);
      setHistory(null);
      setHistoryError(null);
      setSelectedId(saved.id);
      setNotice('Листинг сохранён');
      reload();
    } catch(e) {setFormError(e instanceof Error?e.message:'Не удалось сохранить листинг');}
    finally {setBusy(false);}
  }
  async function showHistory(id:string) {
    if(history?.id===id){setHistory(null);return;}
    setHistoryPending(id);
    setHistoryError(null);
    try {
      const value=await request<{previous:Listing[]}>('/api/listings/'+id+'/history');
      setHistory({id,previous:value.previous});
    } catch(e) {
      setHistoryError({id,message:e instanceof Error?e.message:'Не удалось открыть историю'});
    } finally {setHistoryPending(null);}
  }
  async function dismiss(id:string) {
    if(busy) return;
    setBusy(true);
    try {
      await request('/api/listings/reviews/'+id+'/dismiss',{method:'POST',headers:{'x-csrf-token':csrf}});
      reload();
    } catch(e) {setActionError(e instanceof Error?e.message:'Не удалось убрать анонс из очереди');}
    finally {setBusy(false);}
  }

  const visible=(archive?data?.archive:data?.upcoming)??[];
  const selected=visible.find(item=>item.id===selectedId)??visible[0];
  const emptyMessage=archive?'В архиве пока нет листингов.':exchange!=='all'||market!=='all'?
    'Листингов по этим фильтрам пока нет.':data?.bybit.state==='available'?
      'Предстоящих листингов пока нет.':'Сохранённых предстоящих листингов пока нет.';
  return <section className="listing-page" aria-labelledby="listings-title">
    <div className="listing-head">
      <div><h1 id="listings-title">Листинги</h1><p>{archive?'Архив листингов Binance и Bybit':'Предстоящий старт торгов на Binance и Bybit'}</p></div>
      <div className="listing-actions"><button onClick={reload}>Обновить</button>
        <button className="listing-primary" onClick={()=>edit({...blank,exchange:exchange==='all'?'binance':exchange,market:market==='all'?'spot':market})}>Добавить листинг</button></div>
    </div>
    {current?.error&&<p className="error" role="alert">{current.error}</p>}
    {actionError&&<p className="error" role="alert">{actionError}</p>}
    {notice&&<p className="listing-notice" role="status">{notice}</p>}
    {draft&&<form ref={form} onSubmit={save} className="listing-form">
      <h2>{draft.id?'Уточнить листинг':'Новый листинг'}</h2>
      <fieldset disabled={busy}>
        <label><span id="listing-form-exchange">Биржа</span><select aria-labelledby="listing-form-exchange" value={draft.exchange} disabled={Boolean(draft.id)} onChange={e=>update('exchange',e.target.value as ListingExchange)}>
          <option value="binance">Binance</option><option value="bybit">Bybit</option></select></label>
        <label><span id="listing-form-market">Рынок</span><select aria-labelledby="listing-form-market" value={draft.market} onChange={e=>update('market',e.target.value as ListingMarket)}>
          <option value="spot">Спот</option><option value="perpetual">Бессрочный контракт</option></select></label>
        <label>Торговая пара<input id="listing-symbol" value={draft.symbol} onChange={e=>update('symbol',e.target.value)} required maxLength={43} placeholder="ABCUSDT"/></label>
        <label><span id="listing-form-status">Статус</span><select aria-labelledby="listing-form-status" value={draft.status} onChange={e=>update('status',e.target.value as ListingStatus)}>
          {Object.entries(statusLabel).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <label className="listing-wide">Заголовок анонса<input value={draft.title} onChange={e=>update('title',e.target.value)} required maxLength={500}/></label>
        <label className="listing-wide">Ссылка на официальный анонс<input type="url" value={draft.url} onChange={e=>update('url',e.target.value)} required maxLength={2048}/></label>
        <label>Начало торгов (UTC)<input type="datetime-local" step="1" value={draft.startsAt} onChange={e=>update('startsAt',e.target.value)}/></label>
        <label>Начало депозитов (UTC)<input type="datetime-local" step="1" value={draft.depositsAt} onChange={e=>update('depositsAt',e.target.value)}/></label>
        <label>Публикация (UTC)<input type="datetime-local" step="1" value={draft.publishTime} onChange={e=>update('publishTime',e.target.value)}/></label>
        <div className="listing-actions listing-wide"><button type="submit" className="listing-primary">Сохранить</button>
          <button type="button" onClick={()=>setDraft(null)}>Закрыть</button></div>
      </fieldset>
      {formError&&<p className="error" role="alert">{formError}</p>}
    </form>}
    <div className="listing-layout">
      <section className="listing-box" aria-label="Календарь листингов" aria-busy={!current}>
        <div className="listing-filters">
          <div role="group" aria-label="Биржа">{(['all','binance','bybit'] as const).map(value=><button key={value}
            aria-pressed={exchange===value} onClick={()=>{setExchange(value);setOffset(0);}}>
            {value==='all'?'Все биржи':exchangeLabel[value]}
          </button>)}</div>
          <label>Рынок <select value={market} onChange={e=>{setMarket(e.target.value as typeof market);setOffset(0);}}>
            <option value="all">Все рынки</option><option value="spot">Спот</option><option value="perpetual">Фьючерсы</option>
          </select></label>
        </div>
        {!current&&<p className="listing-empty" role="status">Загрузка календаря…</p>}
        {current&&!visible.length&&<div className="listing-empty" role="status">
          <p>{data?emptyMessage:'Не удалось загрузить календарь.'}</p>
          {data&&!archive&&exchange!=='bybit'&&data.binance.state==='unavailable'&&<p>Анонсы Binance можно добавить вручную, пока лента недоступна.</p>}
        </div>}
        {[...dayGroups(visible,archive)].map(([day,{heading,rows}])=><div className="listing-day-group" key={day}>
          <h2 className="listing-day">{heading}</h2>
          {rows.map(item=><div className="listing-row-wrap" key={item.id}><button className="listing-row" aria-label={'Открыть листинг '+item.symbol} aria-pressed={item.id===selected?.id} onClick={()=>select(item.id)}>
            <span className="listing-row-time"><strong>{item.startsAt===null?'—':times.format(item.startsAt)}</strong>
              <small>{item.startsAt===null?'Ожидается':'МСК'}</small></span>
            <span className="listing-pair"><strong>{item.symbol}</strong>
              <small><span className="listing-exchange" data-exchange={item.exchange}>{exchangeLabel[item.exchange]}</span>{marketLabel[item.market]}</small>
            </span>
            <span className="listing-status" data-status={item.startsAt===null&&item.status==='announced'?'pending':item.status}>
              {item.status==='announced'&&item.startsAt===null?'Время уточняется':statusLabel[item.status]}
            </span>
            <span className="listing-arrow" aria-hidden="true">›</span>
          </button><span className="listing-row-copy"><CopyTicker symbol={item.symbol}/></span></div>)}
        </div>)}
        <div className="listing-footer">
          {archive&&data&&(data.hasMoreArchive||offset>0)&&<nav className="listing-pages" aria-label="Страницы архива">
            <button disabled={offset===0} onClick={()=>setOffset(Math.max(offset-30,0))}>Назад</button>
            <span>Страница {offset/30+1}</span>
            <button disabled={!data.hasMoreArchive} onClick={()=>setOffset(offset+30)}>Дальше</button>
          </nav>}
          <button className="listing-text-button" onClick={()=>{setArchive(!archive);setOffset(0);}}>
            {archive?'К предстоящим листингам':'Архив'}
          </button>
        </div>
      </section>
      <aside className="listing-sidebar" aria-label="Выбранный листинг" tabIndex={-1} ref={details}>
        {selected&&<ListingDetails item={selected} archive={archive}>
          <div className="listing-entry-actions">
            <button onClick={()=>edit(fromListing(selected))}>Уточнить</button>
            <button aria-expanded={history?.id===selected.id} disabled={historyPending!==null} onClick={()=>void showHistory(selected.id)}>
              {historyPending===selected.id?'Загрузка…':'История'}
            </button>
          </div>
          {history?.id===selected.id&&<div className="listing-history">
            {history.previous.length===0?<p>Изменений пока нет</p>:<ul>{history.previous.map(previous=><li key={previous.version}>
              <span>{when(previous.updatedAt,true)}</span><strong>{statusLabel[previous.status]}</strong>
              <span>Торги · {previous.startsAt===null?'Уточняется':when(previous.startsAt,true)}</span>
              <span>Депозиты · {when(previous.depositsAt,true)}</span>
              <a href={previous.url} target="_blank" rel="noopener noreferrer">{previous.title}</a>
            </li>)}</ul>}
          </div>}
          {historyError?.id===selected.id&&<p className="error" role="alert">{historyError.message}</p>}
        </ListingDetails>}
        <div className="listing-box listing-sources">
          <details>
            <summary>Как попадают анонсы</summary>
            {(['binance','bybit'] as const).map(venue=><div className="listing-source-row" key={venue}>
              <a href={announcements[venue]} target="_blank" rel="noopener noreferrer">Анонсы {exchangeLabel[venue]} <span aria-hidden="true">↗</span></a>
              <small>{venue==='binance'?'Публичные анонсы · проверка каждые 2 минуты':'Лента официальных анонсов'}</small>
              {data?.[venue].lastSuccessAt!=null&&<small>Последняя успешная синхронизация · {utc.format(data[venue].lastSuccessAt)} UTC</small>}
              {data?.[venue].state==='available'&&<small className="listing-source-state" data-state="available">{sourceLabel.available}</small>}
            </div>)}
          </details>
          {data&&(['binance','bybit'] as const).map(venue=>data[venue].state!=='available'&&
            <p key={venue} className="listing-source-state" data-state={data[venue].state}>{exchangeLabel[venue]} · {sourceLabel[data[venue].state]}</p>)}
        </div>
      </aside>
    </div>
    {data&&data.reviews.length>0&&<section className="listing-reviews" aria-labelledby="review-title">
      <h2 id="review-title">Анонсы на проверку</h2>
      <ul>{data.reviews.map(item=><li key={item.id}>
        <div><a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a><p>{item.reason}</p></div>
        <div className="listing-entry-actions">
          {item.events.map(linked=><button key={linked.id} onClick={()=>edit(fromListing(linked))}>
            Уточнить {item.events.length>1?linked.symbol+' · '+marketLabel[linked.market]:''}
          </button>)}
          {!item.events.length&&<button onClick={()=>edit({...blank,exchange:item.exchange,title:item.title,url:item.url,publishTime:dateValue(item.publishTime)})}>Уточнить</button>}
          <button disabled={busy} onClick={()=>void dismiss(item.id)}>Убрать из проверки</button>
        </div>
      </li>)}</ul>
    </section>}
  </section>;
}

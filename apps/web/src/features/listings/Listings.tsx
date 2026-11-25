import {useCallback,useEffect,useRef,useState} from 'react';
import type {FormEvent} from 'react';
import type {Listing,ListingCalendar} from '../../../../server/src/listings/store.ts';
import type {ListingExchange,ListingMarket,ListingStatus} from '../../../../server/src/listings/normalize.ts';
import './listings.css';

const utc=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'});
const when=(at:number|null)=>at===null?'—':utc.format(at)+' UTC';
const launches=(at:number|null)=>at===null?'Время уточняется':when(at);
const exchangeLabel={binance:'Binance',bybit:'Bybit'};
const marketLabel={spot:'Спот',perpetual:'Бессрочный контракт'};
const statusLabel={announced:'Объявлен',postponed:'Перенесён',cancelled:'Отменён',launched:'Торги открыты'};
const bybitLabel={available:'Синхронизация работает',partial:'Часть статей недоступна',unavailable:'Источник недоступен',waiting:'Ожидается синхронизация'};
const dateValue=(time:number|null|undefined)=>time==null?'':new Date(time).toISOString().slice(0,19);
const parseDate=(value:string)=>value?Date.parse(value+'Z'):null;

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
  const [data,setData]=useState<ListingCalendar|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [archive,setArchive]=useState(false);
  const [offset,setOffset]=useState(0);
  const [market,setMarket]=useState<ListingMarket|'all'>('all');
  const [exchange,setExchange]=useState<ListingExchange|'all'>('all');
  const [draft,setDraft]=useState<Draft|null>(null);
  const [formError,setFormError]=useState('');
  const [history,setHistory]=useState<{id:string;previous:Listing[]}|null>(null);
  const [historyPending,setHistoryPending]=useState<string|null>(null);
  const [historyError,setHistoryError]=useState<{id:string;message:string}|null>(null);
  const form=useRef<HTMLFormElement>(null);
  const loadVersion=useRef(0);
  const load=useCallback(async(signal?:AbortSignal)=>{
    const version=++loadVersion.current;
    const params=new URLSearchParams({archiveOffset:String(offset)});
    if(exchange!=='all') params.set('exchange',exchange);
    if(market!=='all') params.set('market',market);
    try {
      const value=await request<ListingCalendar>('/api/listings?'+params,{signal});
      if(!signal?.aborted&&version===loadVersion.current){setData(value);setError('');}
    } catch(e) {
      if(!signal?.aborted&&version===loadVersion.current) setError(e instanceof Error?e.message:'Календарь временно недоступен');
    } finally {
      if(!signal?.aborted&&version===loadVersion.current) setLoading(false);
    }
  },[offset,exchange,market]);
  useEffect(()=>{
    const controller=new AbortController();
    void load(controller.signal);
    const interval=setInterval(()=>void load(controller.signal),60_000);
    return ()=>{controller.abort();clearInterval(interval);};
  },[load]);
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
      await request(id?'/api/listings/'+id:'/api/listings',{
        method:id?'PATCH':'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(body),
      });
      setDraft(null);
      setHistory(null);
      setNotice('Листинг сохранён');
      await load();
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
      await load();
    } catch(e) {setError(e instanceof Error?e.message:'Не удалось убрать анонс из очереди');}
    finally {setBusy(false);}
  }

  const visible=(archive?data?.archive:data?.upcoming)??[];
  const limited=data&&(data.bybit.state!=='available'||exchange!=='bybit');
  return <section className="listing-page" aria-labelledby="listings-title">
    <div className="toolbar listing-toolbar">
      <h1 id="listings-title">Листинги</h1>
      <div className="listing-actions"><button onClick={()=>void load()} disabled={loading}>Обновить</button>
        <button className="listing-primary" onClick={()=>edit(blank)}>Добавить листинг</button></div>
    </div>
    {data&&<div className="listing-sources" aria-label="Состояние источников">
      <div><strong>Bybit</strong><span data-state={data.bybit.state}>{bybitLabel[data.bybit.state]}</span>
        <small>Последняя успешная синхронизация · {data.bybit.lastSuccessAt===null?'Ожидается':when(data.bybit.lastSuccessAt)}</small></div>
      <div><strong>Binance</strong><span>Ручной ввод</span><small>Для подключения автоматического канала нужен ключ Binance</small></div>
    </div>}
    {error&&<p className="error" role="alert">{error}</p>}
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
    {data&&<div className="listing-controls">
      <div className="segment" aria-label="Период календаря">
        <button aria-pressed={!archive} onClick={()=>setArchive(false)}>Предстоящие</button>
        <button aria-pressed={archive} onClick={()=>setArchive(true)}>Архив</button>
      </div>
      <label><span id="listing-filter-exchange">Биржа</span><select aria-labelledby="listing-filter-exchange" value={exchange} onChange={e=>{setExchange(e.target.value as ListingExchange|'all');setOffset(0);}}>
        <option value="all">Все биржи</option><option value="binance">Binance</option><option value="bybit">Bybit</option></select></label>
      <label><span id="listing-filter-market">Рынок</span><select aria-labelledby="listing-filter-market" value={market} onChange={e=>{setMarket(e.target.value as ListingMarket|'all');setOffset(0);}}>
        <option value="all">Все рынки</option><option value="spot">Спот</option><option value="perpetual">Бессрочные контракты</option></select></label>
    </div>}
    {loading&&!data&&<p role="status">Загрузка календаря…</p>}
    {data&&!visible.length&&<div className="listing-empty">
      <strong>{archive?'В архиве нет записей на этой странице':limited?'Нет сохранённых предстоящих листингов':'Нет предстоящих листингов'}</strong>
      {!archive&&limited&&<p>{exchange==='binance'?'Листинги Binance добавляются вручную.':'Проверь состояние источников выше.'}</p>}
    </div>}
    {visible.length>0&&<ul className="listing-events">{visible.map(item=><li key={item.id}>
      <article className="listing-entry">
        <div className="listing-identity"><strong>{item.symbol}</strong><span>{exchangeLabel[item.exchange]} · {marketLabel[item.market]}</span>
          <small>{item.source==='manual'?'Внесён вручную':'Анонс Bybit'}</small></div>
        <div className="listing-time"><strong>{item.status==='cancelled'?'Торги отменены':launches(item.startsAt)}</strong>
          <span>{statusLabel[item.status]}</span><small>Депозиты · {when(item.depositsAt)}</small></div>
        <div className="listing-reference"><a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
          <small>Публикация · {when(item.publishTime)}</small></div>
        <div className="listing-entry-actions"><button onClick={()=>edit(fromListing(item))}>Уточнить</button>
          <button aria-expanded={history?.id===item.id} disabled={historyPending!==null} onClick={()=>void showHistory(item.id)}>История</button></div>
      </article>
      {history?.id===item.id&&<div className="listing-history">
        {history.previous.length===0?<p>Изменений пока нет</p>:<ul>{history.previous.map(previous=><li key={previous.version}>
          <span>{when(previous.updatedAt)}</span><strong>{statusLabel[previous.status]}</strong><span>Торги · {launches(previous.startsAt)}</span>
          <span>Депозиты · {when(previous.depositsAt)}</span>
          <a href={previous.url} target="_blank" rel="noopener noreferrer">{previous.title}</a></li>)}</ul>}
      </div>}
      {historyError?.id===item.id&&<p className="error" role="alert">{historyError.message}</p>}
    </li>)}</ul>}
    {archive&&data&&(data.hasMoreArchive||offset>0)&&<nav className="listing-pages" aria-label="Страницы архива">
      <button disabled={offset===0} onClick={()=>setOffset(Math.max(offset-30,0))}>Назад</button>
      <span>Страница {offset/30+1}</span>
      <button disabled={!data.hasMoreArchive} onClick={()=>setOffset(offset+30)}>Дальше</button>
    </nav>}
    {data&&data.reviews.length>0&&<section className="listing-reviews" aria-labelledby="review-title">
      <h2 id="review-title">Анонсы на проверку</h2>
      <ul>{data.reviews.map(item=><li key={item.id}>
        <div><a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a><p>{item.reason}</p></div>
        <div className="listing-entry-actions">
          {item.events.map(linked=><button key={linked.id} onClick={()=>edit(fromListing(linked))}>
            Уточнить {item.events.length>1?linked.symbol+' · '+marketLabel[linked.market]:''}
          </button>)}
          {!item.events.length&&<button onClick={()=>edit({...blank,exchange:'bybit',title:item.title,url:item.url,publishTime:dateValue(item.publishTime)})}>Уточнить</button>}
          <button disabled={busy} onClick={()=>void dismiss(item.id)}>Убрать из проверки</button>
        </div>
      </li>)}</ul>
    </section>}
  </section>;
}

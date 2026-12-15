import {useEffect,useState} from 'react';
import {api,mutation} from '../../api.ts';
import {listingExchanges,exchangeNames} from '../../../../../packages/contracts/src/exchanges.ts';
import type {Listing,ListingCalendar} from '../../../../../packages/contracts/src/listings.ts';
import {listingDayKey,marketLabel,statusLabel} from './listing-agenda.ts';

type Review=ListingCalendar['reviews'][number];
type Editor={item?:Listing;article?:Review};
const dates={startsAt:'Старт торгов',depositsAt:'Депозиты',publishTime:'Публикация'};
const moscow=(at?:number|null)=>at==null?'':new Date(at+3*3600_000).toISOString().slice(0,23);

export function ListingManagement({csrf,onChanged}:{csrf:string;onChanged:()=>void}){
  const [month,setMonth]=useState(()=>listingDayKey(Date.now()).slice(0,7));
  const [data,setData]=useState<ListingCalendar>();
  const [revision,setRevision]=useState(0);
  const [editor,setEditor]=useState<Editor>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    setData(undefined);setError('');
    void api<ListingCalendar>('listings?month='+month,{signal}).then(result=>{
      if(!signal.aborted)setData(result);
    },reason=>{if(!signal.aborted)setError(reason.message);});
    return ()=>controller.abort();
  },[month,revision]);
  function open(next?:Editor){
    setError('');setNotice('');setEditor(next);
  }
  async function submit(path:string,method:string,message:string,body?:unknown){
    setError('');setNotice('');setBusy(true);
    try{
      await api(path,mutation(csrf,method,body));
      setEditor(undefined);setNotice(message);setRevision(n=>n+1);onChanged();
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  if(editor){
    const {item,article}=editor;
    const source=article??item;
    function save(fields:FormData){
      const time=(name:string)=>fields.get(name)?Date.parse(fields.get(name)+'+03:00'):null;
      void submit(item?'listings/'+item.id:'listings',item?'PATCH':'POST','Листинг сохранён',{
        exchange:item?.exchange??fields.get('exchange'),market:fields.get('market'),symbol:fields.get('symbol'),
        title:fields.get('title'),url:fields.get('url'),status:fields.get('status'),version:item?.version,
        startsAt:time('startsAt'),depositsAt:time('depositsAt'),publishTime:time('publishTime'),
      });
    }
    return <form className="settings-block" onSubmit={e=>{e.preventDefault();save(new FormData(e.currentTarget));}}>
      <h3>{item?'Изменить листинг':'Новый листинг'}</h3>
      <div className="fields">
        <label>Биржа<select name="exchange" disabled={!!item} defaultValue={source?.exchange}>
          {listingExchanges.map(id=><option key={id} value={id}>{exchangeNames[id]}</option>)}</select></label>
        <label>Рынок<select name="market" defaultValue={item?.market}>
          {Object.entries(marketLabel).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label>Торговая пара<input name="symbol" required minLength={2} maxLength={43} placeholder="BTCUSDT" defaultValue={item?.symbol}/></label>
        <label>Статус<select name="status" defaultValue={item?.status}>
          {Object.entries(statusLabel).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label style={{gridColumn:'1/-1'}}>Заголовок анонса<input name="title" required maxLength={500} defaultValue={source?.title}/></label>
        <label style={{gridColumn:'1/-1'}}>Официальная ссылка<input type="url" name="url" required maxLength={2048} defaultValue={source?.url}/></label>
        {(Object.keys(dates) as (keyof typeof dates)[]).map(key=><label key={key}>{dates[key]}, МСК
          <input type="datetime-local" step="any" name={key} defaultValue={moscow(key==='publishTime'?source?.publishTime:item?.[key])}/></label>)}
      </div>
      <p>Если время неизвестно, оставьте поле пустым. Ручная правка имеет приоритет при синхронизации.</p>
      {error&&<p role="alert" className="error">{error}</p>}
      <div className="settings-chart-actions">
        <button className="primary" type="submit" disabled={busy}>Сохранить листинг</button>
        <button type="button" disabled={busy} onClick={()=>open()}>Отмена</button>
      </div>
    </form>;
  }
  const items=data?[...data.upcoming,...data.archive]:[];
  const edit=(item:Listing,article?:Review)=><button type="button" key={item.id} disabled={busy}
    onClick={()=>open({item,article})}>{item.symbol} · {exchangeNames[item.exchange]} · {marketLabel[item.market]} · {item.startsAt?moscow(item.startsAt).slice(0,16).replace('T',' '):'Без даты'}</button>;
  return <section className="settings-block">
    <div className="section-title"><h2>Листинги</h2><button disabled={busy} onClick={()=>open({})}>Добавить листинг</button></div>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p role="status">Загружаю календарь…</p>}
    {data&&<div className="settings-exchanges">
      <h3>На проверку · {data.reviews.length}</h3>
      {data.reviews.map(article=><article key={article.id} style={{overflowWrap:'anywhere'}}>
        <strong>{exchangeNames[article.exchange]} · {article.title}</strong>
        <p>{article.reason}</p>
        <div className="settings-chart-actions">
          {article.url.startsWith('https://')&&<a href={article.url} target="_blank" rel="noopener noreferrer">Открыть анонс</a>}
          {article.events.map(item=>edit(item,article))}
          <button disabled={busy} onClick={()=>open({article})}>Создать из анонса</button>
          <button disabled={busy} onClick={()=>{
            if(window.confirm('Закрыть проверку без изменения календаря?'))
              void submit('listings/reviews/'+encodeURIComponent(article.id)+'/dismiss','POST','Проверка закрыта');
          }}>Закрыть проверку</button>
        </div>
      </article>)}
    </div>}
    <div className="settings-session">
      <label>Месяц <input type="month" value={month} disabled={busy} onChange={e=>{
        if(/^\d{4}-\d{2}$/.test(e.target.value))setMonth(e.target.value);
      }}/></label>
      <button disabled={busy} onClick={()=>setRevision(n=>n+1)}>Обновить список</button>
    </div>
    {data&&<><p>{items.length?'Выберите запись для правки. Время московское.':'Нет записей за этот месяц.'}</p>
      <div className="settings-chart-actions">{items.map(item=>edit(item))}</div></>}
  </section>;
}

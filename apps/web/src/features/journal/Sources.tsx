import {useEffect,useRef,useState,type FormEvent} from 'react';
import {api,mutation} from '../../api.ts';
import {exchangeNames} from '../../../../../packages/contracts/src/exchanges.ts';
import type {JournalSnapshot,JournalCredentials,JournalExchange} from '../../../../../packages/contracts/src/journal.ts';
import {mergeCsv,readCsv,template} from './csv.ts';
import {time,type Trade} from './journal.ts';

export const localMode=import.meta.env?.MODE==='browser';
const blank:JournalSnapshot={configured:false,accounts:[],trades:[]};
export function useAccounts(csrf:string) {
  const [snapshot,setSnapshot]=useState<JournalSnapshot>(blank);
  const [ready,setReady]=useState(localMode);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const pending=useRef(false);
  useEffect(()=>{
    if(localMode)return;
    const controller=new AbortController();
    const refresh=async()=>{
      if(pending.current||document.hidden)return;
      pending.current=true;
      try{
        const data=await api<JournalSnapshot>('journal',{signal:controller.signal});
        if(!controller.signal.aborted){setSnapshot(data);setReady(true);setError('');}
      }catch(e){if(!controller.signal.aborted)setError((e as Error).message);}
      finally{pending.current=false;}
    };
    void refresh();
    const timer=setInterval(refresh,60000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[csrf]);
  async function change(path:string,method:'POST'|'DELETE',body?:JournalCredentials) {
    if(pending.current)throw Error('Обновляем список счетов. Повторите через секунду.');
    pending.current=true;setBusy(true);
    try{
      const data=await api<JournalSnapshot>('journal/accounts'+path,mutation(csrf,method,method==='POST'?body??{}:undefined));
      setSnapshot(data);setError('');setReady(true);
    }finally{pending.current=false;setBusy(false);}
  }
  return {snapshot,ready,busy,error,change};
}

export function Sources({accounts,csv,onCsv}:{accounts:ReturnType<typeof useAccounts>;csv:Trade[];onCsv:(rows:Trade[])=>void}) {
  const {snapshot,ready,busy,change}=accounts;
  const [exchange,setExchange]=useState<JournalExchange>('binance');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [incoming,setIncoming]=useState<Trade[]>([]);
  const [loading,setLoading]=useState(false);
  async function run(task:()=>Promise<void>|void) {
    setError('');setNotice('');
    try{await task();}catch(e){setError((e as Error).message);}
  }
  function connect(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget,fields=new FormData(form);
    const credentials:JournalCredentials={exchange,name:String(fields.get('name')).trim(),apiKey:String(fields.get('key')).trim(),
      secret:String(fields.get('secret')).trim(),...(exchange==='okx'?{passphrase:String(fields.get('phrase'))}:{})};
    form.reset();
    void run(async()=>{await change('','POST',credentials);setNotice('Счёт добавлен. Проверьте статус синхронизации.');});
  }
  return <section className="j-panel j-stack">
    <h2>Источники сделок</h2>
    {error&&<p role="alert" className="error">{error}</p>}
    {notice&&<p role="status" className="j-up">{notice}</p>}
    <div className="j-pair">
      <div className="j-stack">
        <strong>Биржевые счета · бессрочные фьючерсы USDT</strong>
        {snapshot.accounts.map(account=><div key={account.id} className="j-row">
          <div className="j-grow"><b>{exchangeNames[account.exchange]} · {account.name}</b>
            <small>{account.lastSyncAt?'Обновлено '+time(account.lastSyncAt)+' МСК':'Нет синхронизаций'}</small>
            {account.error&&<p className="error">{account.error}</p>}</div>
          <button disabled={busy} onClick={()=>void run(()=>change('/'+encodeURIComponent(account.id)+'/sync','POST'))}>Обновить</button>
          <button disabled={busy} onClick={()=>{
            if(confirm('Удалить счёт «'+account.name+'», ключи и его сделки из дневника?'))
              void run(()=>change('/'+encodeURIComponent(account.id),'DELETE'));
          }}>Удалить</button>
        </div>)}
        {localMode?<p>Для подключения API нужен сервер «Контура». В этой версии доступен импорт CSV.</p>:
          !ready?<p>{accounts.error||'Получаем список счетов…'}</p>:
          !snapshot.configured?<p>Для подключения ключей задайте JOURNAL_ENCRYPTION_KEY на сервере.</p>:
          <details open={!snapshot.accounts.length}>
            <summary>Подключить счёт</summary>
            <form className="j-stack" autoComplete="off" onSubmit={connect}>
              <p>Создайте отдельный ключ только для чтения истории, без прав на торговлю и вывод. Ключи сохраняются на сервере в зашифрованном виде.</p>
              <div className="j-row">
                <select aria-label="Биржа" value={exchange} onChange={event=>setExchange(event.target.value as JournalExchange)}>
                  {(['binance','bybit','okx'] as const).map(x=><option key={x} value={x}>{exchangeNames[x]}</option>)}
                </select>
                <input required className="j-grow" placeholder="Название счёта" aria-label="Название счёта" name="name" maxLength={64}/>
              </div>
              <div className="j-row">
                <input type="password" autoComplete="new-password" className="j-grow" name="key" placeholder="API Key" aria-label="API Key" required minLength={8} maxLength={256}/>
                <input type="password" autoComplete="new-password" className="j-grow" name="secret" placeholder="API Secret" aria-label="API Secret" required minLength={8} maxLength={256}/>
                {exchange==='okx'&&<input type="password" autoComplete="new-password" className="j-grow" required maxLength={128} placeholder="Passphrase" name="phrase" aria-label="Passphrase"/>}
              </div>
              <button disabled={busy} className="primary">{busy?'Запрос к бирже…':'Подключить'}</button>
            </form>
          </details>}
      </div>
      <div className="j-stack">
        <div className="j-between"><strong>CSV · закрытые сделки ({csv.length})</strong>
          <a download="kontur.csv" href={'data:text/csv;charset=utf-8,'+encodeURIComponent(template+'\r\n')}>Скачать шаблон</a></div>
        <p>Одна строка на сделку. Биржа binance, bybit или okx, сторона long или short. Количество в базовой валюте. Комиссии укажите как расход, фандинг со знаком, в USDT.</p>
        <details><summary>Пример строки</summary><code>binance,BTCUSDT,long,2026-03-04T07:15:00Z,2026-03-04T07:45:00Z,68000,68100,0.01,0.68,0,t1</code>
          <p>Время ISO с часовым поясом или Unix в секундах / мс. ID необязателен. Дубли CSV пропускаются. Не загружайте сделки, уже полученные через API.</p></details>
        <input aria-label="CSV со сделками" type="file" accept=".csv,text/csv" disabled={loading} onChange={event=>{
          const file=event.target.files?.[0];event.target.value='';setIncoming([]);
          if(file)void run(async()=>{
            if(file.size>2_000_000)throw Error('Размер файла превышает 2 МБ.');
            setLoading(true);
            try{setIncoming(readCsv(await file.text()));}finally{setLoading(false);}
          });
        }}/>
        <div className="j-row">
          {incoming.length>0&&<button className="primary" onClick={()=>void run(()=>{
            const next=mergeCsv(csv,incoming);onCsv(next);setIncoming([]);
            setNotice('Добавлено сделок: '+(next.length-csv.length)+'. Пропущено дублей: '+(incoming.length-next.length+csv.length)+'.');
          })}>Импортировать ({incoming.length})</button>}
          {csv.length>0&&<button onClick={()=>{if(confirm('Очистить все сделки CSV и их заметки на этом устройстве?'))void run(()=>onCsv([]));}}>Очистить CSV</button>}
        </div>
        <small>CSV, заметки и привязки сигналов остаются в этом браузере и доступны другим пользователям этого профиля.</small>
      </div>
    </div>
  </section>;
}

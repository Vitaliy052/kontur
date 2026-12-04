import {createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {PriceAlert,PriceAlertEvent,PriceAlertSnapshot,TelegramStatus} from '../../../../../packages/contracts/src/price-alerts.ts';
import {api,mutation} from '../../api.ts';
import {notificationSounds,playTone} from '../../notification-audio.ts';
import type {NotificationSound} from '../../notification-audio.ts';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import {VolumeSlider} from '../../components/VolumeSlider.tsx';
import './price-alerts.css';
import {ChartFeedContext} from '../chart/use-chart-fallback.tsx';
import type {Exchange} from '../../../../../packages/contracts/src/market.ts';

type Preferences={sound:NotificationSound|'off';volume:number};
function readPreferences():Preferences {
  try{
    const saved=JSON.parse(localStorage.getItem('kontur.priceAlerts')??'null');
    return {sound:saved?.sound==='off'||Object.hasOwn(notificationSounds,saved?.sound??'')?saved.sound:'bell',
      volume:typeof saved?.volume==='number'&&Number.isFinite(saved.volume)?Math.max(0,Math.min(1,saved.volume)):.6};
  }catch{return {sound:'bell',volume:.6};}
}
function usePriceAlertState(csrf:string){
  const [alerts,setAlerts]=useState<PriceAlert[]>([]),[events,setEvents]=useState<PriceAlertEvent[]>([]);
  const [notifications,setNotifications]=useState<PriceAlertEvent[]>([]),[error,setError]=useState('');
  const [telegram,setTelegram]=useState<TelegramStatus>({configured:false,connected:false,pending:0,failed:0});
  const [preferences,setPreferences]=useState(readPreferences);
  const prefs=useRef(preferences);prefs.current=preferences;
  const cursor=useRef(-1),revision=useRef(0),audio=useRef<AudioContext|null>(null),lastSound=useRef(-Infinity);
  const enableAudio=useCallback(async()=>{
    try {audio.current??=new AudioContext();if(audio.current.state!=='running')await audio.current.resume();return audio.current.state==='running';}
    catch{return false;}
  },[]);
  useEffect(()=>{
    const gesture=()=>void enableAudio();
    window.addEventListener('pointerdown',gesture);window.addEventListener('keydown',gesture);
    return ()=>{window.removeEventListener('pointerdown',gesture);window.removeEventListener('keydown',gesture);void audio.current?.close().catch(()=>{});};
  },[enableAudio]);
  useEffect(()=>{try{localStorage.setItem('kontur.priceAlerts',JSON.stringify(preferences));}catch{/* Keep preferences in memory. */}},[preferences]);
  const refresh=useCallback(async(recovery=false)=>{
    const before=revision.current;
    const snapshot=await api<PriceAlertSnapshot>('price-alerts',{signal:AbortSignal.timeout(10000)}).catch(error=>{setError('Состояние уровней не обновлено: '+error.message);throw error;});
    if(!Array.isArray(snapshot.alerts)||!Array.isArray(snapshot.events)||!Number.isFinite(snapshot.cursor))return false;
    if(before!==revision.current)return false;
    if(recovery)cursor.current=Math.max(cursor.current,snapshot.cursor);
    setAlerts(snapshot.alerts);setEvents(snapshot.events);setError('');
    return true;
  },[]);
  const refreshTelegram=useCallback(async()=>{
    const status=await api<TelegramStatus>('telegram');
    if(typeof status.connected==='boolean')setTelegram(status);
  },[]);
  useEffect(()=>{
    const sync=()=>{void refresh().catch(()=>{});void refreshTelegram().catch(()=>{});};sync();
    const timer=setInterval(sync,15000);
    return ()=>clearInterval(timer);
  },[refresh,refreshTelegram]);
  const receive=useCallback((event:PriceAlertEvent,refreshState=true)=>{
    if(cursor.current<0||event.seq<=cursor.current)return;
    revision.current++;cursor.current=event.seq;
    setAlerts(old=>old.map(alert=>alert.id===event.alertId?{...alert,enabled:false,triggeredAt:event.createdAt}:alert));
    setEvents(old=>[event,...old.filter(item=>item.id!==event.id)].slice(0,200));
    setNotifications(old=>[...old,event].slice(-3));
    const {sound,volume}=prefs.current;
    if(sound!=='off'&&volume>0&&audio.current?.state==='running'&&performance.now()-lastSound.current>600){
      lastSound.current=performance.now();playTone(audio.current,sound,volume);
    }
    if(refreshState)void refresh().catch(()=>{});
  },[refresh]);
  async function change(path:string,method:string,body:unknown){
    revision.current++;
    try{const result=await api<PriceAlert>(path,mutation(csrf,method,body));await refresh();return result;}
    catch(error){await refresh().catch(()=>{});throw error;}
  }
  return {alerts,events,notifications,error,telegram,preferences,setPreferences,refresh,receive,refreshTelegram,
    create:(instrumentId:string,price:string,telegram:boolean)=>change('price-alerts','POST',{instrumentId,price,telegram}),
    update:(alert:PriceAlert,patch:Partial<Pick<PriceAlert,'price'|'enabled'|'telegram'>>)=>change('price-alerts/'+alert.id,'PATCH',{expectedVersion:alert.version,...patch}),
    remove:(alert:PriceAlert)=>change('price-alerts/'+alert.id,'DELETE',{expectedVersion:alert.version}),
    dismiss:(id:string)=>setNotifications(old=>old.filter(event=>event.id!==id)),
    preview:async()=>{if(prefs.current.sound==='off'||prefs.current.volume===0)return true;if(!await enableAudio()||!audio.current)return false;playTone(audio.current,prefs.current.sound,prefs.current.volume);return true;},
    link:async()=>api<{url:string;expiresAt:number}>('telegram/link',mutation(csrf,'POST')),
    disconnect:async()=>{await api('telegram',mutation(csrf,'DELETE'));await refreshTelegram();},
  };
}
type PriceAlerts=ReturnType<typeof usePriceAlertState>;
const Context=createContext<PriceAlerts|null>(null);
export function PriceAlertsProvider({csrf,children}:{csrf:string;children:ReactNode}){
  const state=usePriceAlertState(csrf);
  return <Context.Provider value={state}>{children}</Context.Provider>;
}
export function usePriceAlerts(){const value=useContext(Context);if(!value)throw new Error('PriceAlertsProvider missing');return value;}

function Modal({title,onClose,children}:{title:string;onClose:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{ref.current?.showModal();return ()=>ref.current?.close();},[]);
  return <dialog className="price-alert-dialog" aria-label={title} ref={ref} onCancel={event=>{event.preventDefault();onClose();}}>
    <header><h2>{title}</h2><button type="button" onClick={onClose}>Закрыть</button></header>{children}
    <PriceAlertNotifications onOpen={id=>{onClose();window.dispatchEvent(new CustomEvent('kontur.open-price-alert',{detail:id}));}}/>
  </dialog>;
}
export function PriceAlertEditor({instrumentId,initialPrice,alert,historical,onClose}:{instrumentId:string;initialPrice:string;alert?:PriceAlert;historical?:boolean;onClose:()=>void}){
  const state=usePriceAlerts(),[price,setPrice]=useState(initialPrice),[telegram,setTelegram]=useState(alert?.telegram??false);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[quote,setQuote]=useState<{price:string;at:number}>();
  useEffect(()=>{
    const controller=new AbortController();
    async function refresh(){
      try{
        const data=await api<{bars:{close:string;lastTradeAt?:number;openAt:number}[];asOf:number}>('chart-current?'+new URLSearchParams({instrumentId,frame:'1m'}),{signal:controller.signal});
        const bar=data.bars?.at(-1);if(bar&&!controller.signal.aborted)setQuote({price:bar.close,at:bar.lastTradeAt??Math.min(data.asOf,bar.openAt+59999)});
      }catch{/* Explicit unavailable price below. */}
    }
    void refresh();const timer=setInterval(()=>void refresh(),8000);
    return ()=>{controller.abort();clearInterval(timer);};
  },[instrumentId]);
  return <Modal title="Сигнальный уровень" onClose={onClose}><form onSubmit={event=>{
    event.preventDefault();if(busy)return;
    if(!/^\d+(?:\.\d+)?$/.test(price)||!/[1-9]/.test(price)){setError('Введите положительную цену обычным десятичным числом');return;}
    setBusy(true);setError('');
    void (alert?state.update(alert,{price,telegram}):state.create(instrumentId,price,telegram)).then(onClose).catch(error=>setError(error.message)).finally(()=>setBusy(false));
  }}>
    <p><strong><CopyTicker symbol={instrumentId.split(':')[2]}/></strong> · {instrumentId.startsWith('binance:')?'Binance':'Bybit'}</p>
    <p>Следить за текущей рыночной ценой. {historical?'Прошлые пересечения на историческом графике не учитываются. ':''}Уровень сработает один раз.</p>
    <p role="status">{quote?`Последняя рыночная цена: ${quote.price} · ${new Date(quote.at).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow'})} МСК${Date.now()-quote.at>60000?' · данные устарели':''}`:'Свежая цена пока недоступна — ожидание данных'}</p>
    <label>Цена уровня<input autoFocus required inputMode="decimal" value={price} onChange={event=>setPrice(event.target.value)}/></label>
    <label className="price-alert-telegram"><input type="checkbox" checked={telegram} disabled={!state.telegram.connected&&!telegram} onChange={event=>setTelegram(event.target.checked)}/> Telegram</label>
    {!state.telegram.connected&&<p>Telegram не подключён. Подключение: Настройки → Уведомления.</p>}
    {error&&<p role="alert" className="error">{error}</p>}
    <button className="primary" disabled={busy} type="submit">{alert?'Сохранить уровень':'Создать уровень'}</button>
  </form></Modal>;
}
export function PriceAlertList({instrumentId,onClose}:{instrumentId:string;onClose:()=>void}){
  const feed=useContext(ChartFeedContext);
  const source=feed?.sources[instrumentId.split(':')[0] as Exchange];
  const waiting=feed?.socketInterrupted||source?.state==='off'||source?.state==='recovering'||source?.unavailableIds?.includes(instrumentId);
  const state=usePriceAlerts(),[editing,setEditing]=useState<PriceAlert>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const rows=state.alerts.filter(alert=>alert.instrumentId===instrumentId);
  async function run(action:()=>Promise<unknown>){if(busy)return;setBusy(true);setError('');try{await action();}catch(error){setError((error as Error).message);}finally{setBusy(false);}}
  return <Modal title="Ценовые уровни" onClose={onClose}>
    <p><CopyTicker symbol={instrumentId.split(':')[2]}/> · {instrumentId.startsWith('binance:')?'Binance':'Bybit'}</p>
    {!rows.length&&<p>Уровней пока нет</p>}
    {rows.map(alert=><article key={alert.id} className="price-alert-row"><strong>{alert.price}</strong><span>{alert.enabled?(waiting?'Ожидание данных':'Ожидает пересечения'):alert.triggeredAt?'Сработал':'Приостановлен'}{alert.telegram?' · Telegram':''}</span>
      <div><button type="button" disabled={busy} onClick={()=>setEditing(alert)}>Изменить</button>
      <button type="button" disabled={busy} onClick={()=>void run(()=>state.update(alert,{enabled:!alert.enabled}))}>{alert.enabled?'Приостановить':'Включить заново'}</button>
      <button type="button" disabled={busy} onClick={()=>void run(()=>state.remove(alert))}>Удалить</button></div></article>)}
    {state.events.some(event=>event.instrumentId===instrumentId)&&<details><summary>История срабатываний</summary>
      {state.events.filter(event=>event.instrumentId===instrumentId).map(event=><p key={event.id}>{event.direction==='up'?'↑':'↓'} Уровень {event.level} · цена {event.price} · {new Date(event.marketAt).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} МСК</p>)}
    </details>}
    {(error||state.error)&&<p role="alert" className="error">{error||state.error}</p>}
    {editing&&<PriceAlertEditor instrumentId={instrumentId} initialPrice={editing.price} alert={editing} onClose={()=>setEditing(undefined)}/>}
  </Modal>;
}
export function PriceAlertNotifications({onOpen}:{onOpen:(id:string)=>void}){
  const state=usePriceAlerts();
  return <aside className="price-alert-notifications" aria-label="Срабатывания ценовых уровней" aria-live="polite">
    {state.notifications.map(event=><article className="price-alert-toast" key={event.id}>
      <CopyTicker symbol={event.instrumentId.split(':')[2]}/>
      <button type="button" onClick={()=>{state.dismiss(event.id);onOpen(event.instrumentId);}} aria-label="Открыть график ценового уровня">
        <strong>{event.instrumentId.startsWith('binance:')?'Binance':'Bybit'} · Уровень {event.level}</strong>
        <span>{event.direction==='up'?'↑':'↓'} Цена {event.price} · {new Date(event.marketAt).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow'})} МСК</span>
      </button><button type="button" onClick={()=>state.dismiss(event.id)} aria-label="Скрыть ценовое уведомление">×</button>
    </article>)}
  </aside>;
}
export function PriceAlertSettings(){
  const state=usePriceAlerts(),{preferences,setPreferences,telegram}=state;
  const [previewError,setPreviewError]=useState(false);
  const [error,setError]=useState(''),[link,setLink]=useState<{url:string;expiresAt:number}>(),[busy,setBusy]=useState(false);
  async function run(action:()=>Promise<void>){setBusy(true);setError('');try{await action();}catch(error){setError((error as Error).message);}finally{setBusy(false);}}
  return <><section className="settings-block"><h2>Ценовые уровни</h2><p>Однократное уведомление при пересечении цены. Действует на любой вкладке.</p>
    <div className="fields"><label>Звук ценового уровня<select value={preferences.sound} onChange={event=>setPreferences(old=>({...old,sound:event.target.value as Preferences['sound']}))}>
      {Object.entries(notificationSounds).map(([key,sound])=><option key={key} value={key}>{sound.label}</option>)}<option value="off">Без звука</option>
    </select></label><label>Громкость ценового уровня · {Math.round(preferences.volume*100)}%<VolumeSlider label="Громкость ценового уровня" value={preferences.volume*100} onChange={value=>setPreferences(old=>({...old,volume:value/100}))}/></label></div>
    <button type="button" disabled={preferences.sound==='off'||preferences.volume===0} onClick={()=>void state.preview().then(ok=>setPreviewError(!ok))}>Прослушать ценовой уровень</button>
    {previewError&&<p role="status" className="error">Браузер не разрешил воспроизведение</p>}
  </section><section className="settings-block"><h2>Telegram</h2>
    <p>{telegram.connected?`Подключён${telegram.chatLabel?' · '+telegram.chatLabel:''}`:telegram.configured?'Бот готов. Привяжите личный чат.':'Бот пока не настроен. Создайте бота через /newbot в BotFather и задайте TELEGRAM_BOT_TOKEN на сервере.'}</p>
    <p>В очереди: {telegram.pending}. Не доставлено: {telegram.failed}.</p>
    {telegram.error&&<p role="status">{telegram.error}</p>}
    {telegram.configured&&!telegram.connected&&<button type="button" disabled={busy} onClick={()=>void run(async()=>setLink(await state.link()))}>Привязать Telegram</button>}
    {telegram.connected&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{await state.disconnect();setLink(undefined);})}>Отключить Telegram</button>}
    {link&&link.expiresAt>Date.now()&&<p><a href={link.url} target="_blank" rel="noreferrer">Открыть бота и нажать Start</a> · Ссылка до {new Date(link.expiresAt).toLocaleTimeString('ru-RU')}</p>}
    {telegram.configured&&<button type="button" disabled={busy} onClick={()=>void run(state.refreshTelegram)}>Проверить подключение</button>}
    {error&&<p role="alert" className="error">{error}</p>}
  </section></>;
}

import {withTimeout} from '../../request-signal.ts';
import {exchangeName} from '../../../../../packages/contracts/src/exchanges.ts';
import {useVisibleEffect} from '../../visible-effect.ts';
import {createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {PriceAlert,PriceAlertEvent,PriceAlertSnapshot,TelegramStatus} from '../../../../../packages/contracts/src/price-alerts.ts';
import {api,mutation} from '../../api.ts';
import {notificationSounds,playTone} from '../../notification-audio.ts';
import type {NotificationSound} from '../../notification-audio.ts';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import {VolumeSlider} from '../../components/VolumeSlider.tsx';
import './price-alerts.css';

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
  const refresh=useCallback(async(recovery=false,signal?:AbortSignal)=>{
    const before=revision.current;
    const timeout=signal?withTimeout(signal,10_000):AbortSignal.timeout(10_000);
    const snapshot=await api<PriceAlertSnapshot>('price-alerts',{signal:timeout}).catch(error=>{
      if(!signal?.aborted)setError('Состояние уровней не обновлено: '+error.message);
      throw error;
    });
    if(signal?.aborted)return false;
    if(!Array.isArray(snapshot.alerts)||!Array.isArray(snapshot.events)||!Number.isFinite(snapshot.cursor))return false;
    if(before!==revision.current)return false;
    if(recovery)cursor.current=Math.max(cursor.current,snapshot.cursor);
    setAlerts(snapshot.alerts);setEvents(snapshot.events);setError('');
    return true;
  },[]);
  const refreshTelegram=useCallback(async(signal?:AbortSignal)=>{
    const status=await api<TelegramStatus>('telegram',{signal});
    if(!signal?.aborted&&typeof status.connected==='boolean')setTelegram(status);
  },[]);
  useVisibleEffect(()=>{
    const controller=new AbortController();
    const sync=()=>{
      void refresh(false,controller.signal).catch(()=>{});
      void refreshTelegram(controller.signal).catch(()=>{});
    };
    sync();
    const timer=setInterval(sync,15000);
    return ()=>{controller.abort();clearInterval(timer);};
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
    if(refreshState&&!document.hidden)void refresh().catch(()=>{});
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

export function PriceAlertNotifications({onOpen}:{onOpen:(id:string)=>void}){
  const state=usePriceAlerts();
  return <aside className="price-alert-notifications" aria-label="Срабатывания ценовых уровней" aria-live="polite">
    {state.notifications.map(event=><article className="price-alert-toast" key={event.id}>
      <CopyTicker symbol={event.instrumentId.split(':')[2]}/>
      <button type="button" onClick={()=>{state.dismiss(event.id);onOpen(event.instrumentId);}} aria-label="Открыть график ценового уровня">
        <strong>{exchangeName(event.instrumentId)} · Уровень {event.level}</strong>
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

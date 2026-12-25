import {exchangeName} from '../../../../../packages/contracts/src/exchanges.ts';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {RuleId} from '../../../../../packages/contracts/src/settings.ts';
import type {Signal} from '../../../../../packages/contracts/src/wire.ts';
import {ruleLabels} from '../settings/Settings.tsx';
import './signal-alerts.css';
import {notificationSounds as sounds,playTone,type NotificationSound} from '../../notification-audio.ts';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import {VolumeSlider} from '../../components/VolumeSlider.tsx';

const colors={amber:'Янтарь',mint:'Мята',sky:'Небо',lilac:'Сирень'} as const;
type Color=keyof typeof colors;
type Sound=NotificationSound;
type Preferences={sound:Sound|'off';color:Color;volume:number;muted:boolean;desktop:boolean};
type Highlight={seq:number;startedAt:number};
const storageKey='kontur.signalAlerts';
const defaults:Preferences={sound:'double',color:'amber',volume:1,muted:false,desktop:false};
const highlightMs=7000;
const soundInterval=600;

function readPreferences():Preferences {
  try {
    const value=JSON.parse(localStorage.getItem(storageKey)??'null') as Partial<Preferences>|null;
    const sound=value?.sound,color=value?.color;
    return {sound:typeof sound==='string'&&(sound==='off'||Object.hasOwn(sounds,sound))?sound:defaults.sound,
      color:typeof color==='string'&&Object.hasOwn(colors,color)?color:defaults.color,
      volume:typeof value?.volume==='number'&&Number.isFinite(value.volume)?Math.max(0,Math.min(1,value.volume)):defaults.volume,
      muted:value?.muted===true,desktop:value?.desktop===true};
  }catch{return defaults;}
}


function notify(signal:Signal) {
  try {
    if(typeof Notification==='undefined'||Notification.permission!=='granted')return;
    const [,,symbol]=signal.instrumentId.split(':');
    const notification=new Notification(symbol+' · '+ruleLabels[signal.ruleId],{
      body:'Контур · '+exchangeName(signal.instrumentId),
      tag:'kontur-'+signal.instrumentId+'-'+signal.ruleId,silent:true,
    });
    notification.onclick=()=>{window.focus();notification.close();};
  }catch{/* Some browsers only support notifications from a service worker. */}
}

export function useSignalAlerts(visible:string[],active:boolean,hiddenRules:ReadonlySet<RuleId>,background=false,exchange='all') {
  const [preferences,setPreferences]=useState(readPreferences);
  const [soundReady,setSoundReady]=useState(false);
  const [highlights,setHighlights]=useState(()=>new Map<string,Highlight>());
  const [notifications,setNotifications]=useState<Signal[]>([]);
  const context=useRef<AudioContext|null>(null);
  const pending=useRef<Signal[]>([]);
  const nextSound=useRef(0);
  const receive=useCallback((signal:Signal)=>{pending.current.push(signal);},[]);
  const dismiss=useCallback((seq:number)=>setNotifications(prior=>prior.filter(signal=>signal.seq!==seq)),[]);
  const sound=useCallback(()=>{
    const startedAt=performance.now(),audio=context.current;
    const choice=preferences.sound;
    if(!preferences.muted&&choice!=='off'&&preferences.volume>0&&audio?.state==='running'&&startedAt>=nextSound.current) {
      nextSound.current=startedAt+Math.max(soundInterval,playTone(audio,choice,preferences.volume));
      return true;
    }
    return false;
  },[preferences.sound,preferences.volume,preferences.muted]);
  const highlight=useCallback((keys:string[],seq:number)=>{
    const startedAt=performance.now();
    setHighlights(prior=>new Map([...prior,...keys.map(key=>[key,{seq,startedAt}] as const)]));
    sound();
  },[sound]);

  useEffect(()=>{
    try{localStorage.setItem(storageKey,JSON.stringify(preferences));}catch{/* Preferences remain available in this tab. */}
  },[preferences]);

  const enableSound=useCallback(async()=>{
    try {
      if(!context.current) {
        const next=new AudioContext();
        context.current=next;
        next.onstatechange=()=>setSoundReady(next.state==='running');
      }
      const audio=context.current;
      if(audio.state!=='running') await audio.resume();
      setSoundReady(audio.state==='running');
      return audio.state==='running';
    }catch{return false;}
  },[]);

  useEffect(()=>{
    if(soundReady) return;
    const onGesture=()=>{void enableSound();};
    window.addEventListener('click',onGesture);
    window.addEventListener('keydown',onGesture);
    return ()=>{
      window.removeEventListener('click',onGesture);
      window.removeEventListener('keydown',onGesture);
    };
  },[enableSound,preferences.sound,soundReady]);
  useEffect(()=>()=>{
    const audio=context.current;
    if(!audio) return;
    audio.onstatechange=null;
    void audio.close().catch(()=>{});
    context.current=null;
  },[]);

  useEffect(()=>{
    const arrivals=pending.current;
    pending.current=[];
    if(!background) setNotifications(prior=>prior.length?[]:prior);
    if(!arrivals.length) return;
    const hits=arrivals.filter(signal=>!hiddenRules.has(signal.ruleId)&&
      (exchange==='all'||signal.instrumentId.startsWith(exchange+':')));
    if(preferences.desktop&&document.hidden&&(background||active))hits.forEach(notify);
    if(background) {
      if(hits.length) {
        setNotifications(prior=>[...prior,...hits].slice(-3));
        sound();
      }
      return;
    }
    if(!active) return;
    const shown=new Set(visible);
    const shownHits=hits.filter(signal=>shown.has(signal.instrumentId));
    if(!shownHits.length) return;
    highlight(shownHits.map(s=>s.instrumentId),shownHits[shownHits.length-1].seq);
  },[active,background,exchange,hiddenRules,highlight,sound,visible,preferences.desktop]);

  useEffect(()=>{
    if(!highlights.size) return;
    const expires=Math.min(...Array.from(highlights.values(),highlight=>highlight.startedAt+highlightMs));
    const timer=setTimeout(()=>{
      const cutoff=performance.now()-highlightMs;
      setHighlights(current=>new Map([...current].filter(([,highlight])=>highlight.startedAt>cutoff)));
    },Math.max(0,expires-performance.now()));
    return ()=>clearTimeout(timer);
  },[highlights]);

  return {preferences,setPreferences,soundReady,enableSound,receive,sound,highlights,highlight,notifications,dismiss,
    preview:async(sound:Sound)=>{
      if(!await enableSound()||!context.current) return false;
      playTone(context.current,sound,preferences.volume);
      return true;
    },
  };
}

export function SignalAlertRing({startedAt}:{startedAt:number}) {
  const [delay]=useState(()=>Math.min(0,startedAt-performance.now()));
  return <span className="signal-alert-ring" aria-hidden="true"
    style={{animationDuration:`${highlightMs}ms`,animationDelay:`${delay}ms`}}/>;
}

export type SignalAlerts=ReturnType<typeof useSignalAlerts>;

function SignalToast({signal,color,onOpen,onDismiss}:{signal:Signal;color:Color;onOpen:()=>void;onDismiss:(seq:number)=>void}) {
  const [hovered,setHovered]=useState(false);
  const [focused,setFocused]=useState(false);
  useEffect(()=>{
    if(hovered||focused) return;
    const timer=setTimeout(()=>onDismiss(signal.seq),8000);
    return ()=>clearTimeout(timer);
  },[hovered,focused,onDismiss,signal.seq]);
  return <div className="signal-toast-wrap"><button type="button" className="signal-toast" data-signal-color={color} onClick={onOpen}
    onMouseEnter={()=>setHovered(true)} onMouseLeave={()=>setHovered(false)} onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)}
    aria-label={`${signal.instrumentId.split(':')[2]} · ${ruleLabels[signal.ruleId]}. Открыть скринер`}>
    <span className="signal-toast-icon" aria-hidden="true">⌁</span>
    <span className="signal-toast-copy"><strong>{signal.instrumentId.split(':')[2]}</strong><span>{ruleLabels[signal.ruleId]}</span></span>
    <span className="signal-toast-arrow" aria-hidden="true">↗</span>
  </button><span className="signal-toast-ticker"><CopyTicker symbol={signal.instrumentId.split(':')[2]}/></span></div>;
}

export function SignalNotifications({alerts,onOpen,children,background=true}:{alerts:SignalAlerts;onOpen:()=>void;children?:React.ReactNode;background?:boolean}) {
  return <aside className="signal-notifications" aria-label="Новые сигналы" aria-live="polite" aria-relevant="additions">
    {children}
    {background&&alerts.notifications.map(signal=><SignalToast key={signal.seq} signal={signal} color={alerts.preferences.color}
      onOpen={onOpen} onDismiss={alerts.dismiss}/>) }
  </aside>;
}
const candleHeights=[12,17,15,27,22,33,28,38,32,49,41,50];

export function SignalAlertSettings({alerts}:{alerts:SignalAlerts}) {
  const {preferences,setPreferences,preview}=alerts;
  const [previewError,setPreviewError]=useState(false);
  const supported=typeof Notification!=='undefined';
  const [permission,setPermission]=useState(()=>supported?Notification.permission:undefined);
  const [requesting,setRequesting]=useState(false);
  const [permissionError,setPermissionError]=useState(false);
  async function toggleDesktop(enabled:boolean){
    setPermissionError(false);
    if(enabled&&Notification.permission!=='granted'){
      setRequesting(true);
      try{
        const result=await Notification.requestPermission();
        setPermission(result);
        if(result!=='granted'){setPermissionError(true);return;}
      }catch{setPermissionError(true);return;}
      finally{setRequesting(false);}
    }
    setPreferences(prev=>({...prev,desktop:enabled}));
  }
  return <section className="settings-block signal-alert-settings" aria-labelledby="signal-alert-title">
    <div className="section-title"><h2 id="signal-alert-title">Уведомления скринера</h2></div>
    <p>В других разделах «Контура» новые сигналы появляются справа внизу. Нажмите на уведомление, чтобы открыть скринер.</p>
    <label><input type="checkbox" checked={preferences.desktop&&permission==='granted'}
      disabled={!supported||requesting||permission==='denied'} onChange={event=>void toggleDesktop(event.target.checked)}/>
      Системные уведомления, когда вкладка скрыта</label>
    {!supported?<p role="status">Браузер не поддерживает уведомления на этой странице.</p>:
      permission==='denied'?<p role="status">Разрешите уведомления в настройках сайта в браузере.</p>:
      permissionError?<p role="status">Браузер не дал разрешение на уведомления.</p>:null}
    <div className="signal-alert-controls">
      <div className="fields"><label>Звуковой сигнал
        <select value={preferences.sound} onChange={event=>{
          setPreviewError(false);
          setPreferences(prev=>({...prev,sound:event.target.value as Preferences['sound']}));
        }}>
          {Object.entries(sounds).map(([key,sound])=><option value={key} key={key}>{sound.label}</option>)}
          <option value="off">Без звука в скринере</option>
        </select>
      </label><label>Громкость скринера · {Math.round(preferences.volume*100)}%
        <VolumeSlider label="Громкость скринера" value={preferences.volume*100}
          onChange={value=>setPreferences(prev=>({...prev,volume:value/100}))}/>
      </label></div>
      <button type="button" disabled={preferences.sound==='off'} onClick={()=>{
        if(preferences.sound!=='off') void preview(preferences.sound).then(played=>setPreviewError(!played));
      }}>Прослушать</button>
      {preferences.sound!=='off'&&!alerts.soundReady&&<button type="button" className="signal-sound-enable"
        onClick={()=>void alerts.enableSound().then(enabled=>setPreviewError(!enabled))}>Включить звук</button>}
      {previewError&&<span role="status" className="signal-preview-error">Браузер не разрешил воспроизведение</span>}
    </div>
    <fieldset className="signal-palette">
      <legend>Подсветка карточки при сигнале</legend>
      <div className="signal-palette-options">{(Object.keys(colors) as Color[]).map(color=><label key={color}>
        <span className="signal-palette-name"><input type="radio" name="signal-highlight" checked={preferences.color===color}
          onChange={()=>setPreferences(prev=>({...prev,color}))}/>{colors[color]}</span>
        <span className="signal-color-preview" data-signal-color={color} aria-hidden="true">
          <span className="signal-preview-heading"><b>SOLUSDT</b><span>Новый сигнал</span></span>
          <span className="signal-preview-chart">{candleHeights.map((bottom,index)=><i key={index}
            className={index%4===2?'down':undefined} style={{bottom:bottom+'%',height:(5+index%3*2)+'px'}}/>)}</span>
        </span>
      </label>)}</div>
    </fieldset>
  </section>;
}

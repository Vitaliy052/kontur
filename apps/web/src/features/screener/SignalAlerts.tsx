import {useCallback,useEffect,useRef,useState} from 'react';
import type {RuleId} from '../../../../../packages/contracts/src/settings.ts';
import type {Signal} from '../../../../../packages/contracts/src/wire.ts';
import './signal-alerts.css';

const colors={amber:'Янтарь',mint:'Мята',sky:'Небо',lilac:'Сирень'} as const;
const sounds={
  double:{label:'Двойной тон',wave:'sine',notes:[[660,0,.085],[880,.1,.13]]},
  bell:{label:'Колокольчик',wave:'sine',notes:[[1046,0,.19],[1568,.02,.1]]},
  single:{label:'Один тон',wave:'triangle',notes:[[520,0,.15]]},
  rising:{label:'Три ноты вверх',wave:'sine',notes:[[523.25,0,.2],[659.25,.17,.2],[783.99,.34,.38]]},
  chimes:{label:'Перезвон',wave:'sine',notes:[[987.77,0,.23],[739.99,.14,.24],[880,.32,.23],[659.25,.49,.29]]},
  falling:{label:'Мягкий спуск',wave:'triangle',notes:[[659.25,0,.31],[440,.26,.38]]},
} as const;
type Color=keyof typeof colors;
type Sound=keyof typeof sounds;
type Preferences={sound:Sound|'off';color:Color};
type Highlight={seq:number;startedAt:number};
const storageKey='kontur.signalAlerts';
const defaults:Preferences={sound:'double',color:'amber'};
const highlightMs=7000;
const soundInterval=600;

function readPreferences():Preferences {
  try {
    const value=JSON.parse(localStorage.getItem(storageKey)??'null') as Partial<Preferences>|null;
    const sound=value?.sound,color=value?.color;
    return {sound:typeof sound==='string'&&(sound==='off'||Object.hasOwn(sounds,sound))?sound:defaults.sound,
      color:typeof color==='string'&&Object.hasOwn(colors,color)?color:defaults.color};
  }catch{return defaults;}
}

function play(context:AudioContext,sound:Sound) {
  const {wave,notes}=sounds[sound];
  const base=context.currentTime+.01;
  let durationMs=0;
  for(const [frequency,offset,duration] of notes) {
    const start=base+offset,end=start+duration;
    durationMs=Math.max(durationMs,(offset+duration)*1000+10);
    const oscillator=context.createOscillator();
    const gain=context.createGain();
    oscillator.type=wave;
    oscillator.frequency.value=frequency;
    gain.gain.setValueAtTime(.0001,start);
    gain.gain.exponentialRampToValueAtTime(.06,start+.012);
    gain.gain.exponentialRampToValueAtTime(.0001,end);
    oscillator.connect(gain).connect(context.destination);
    oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
    oscillator.start(start);
    oscillator.stop(end);
  }
  return durationMs;
}

export function useSignalAlerts(visible:string[],active:boolean,hiddenRules:ReadonlySet<RuleId>) {
  const [preferences,setPreferences]=useState(readPreferences);
  const [soundReady,setSoundReady]=useState(false);
  const [highlights,setHighlights]=useState(()=>new Map<string,Highlight>());
  const context=useRef<AudioContext|null>(null);
  const pending=useRef<Signal[]>([]);
  const nextSound=useRef(0);
  const receive=useCallback((signal:Signal)=>{pending.current.push(signal);},[]);
  const highlight=useCallback((keys:string[],seq:number)=>{
    const startedAt=performance.now();
    setHighlights(prior=>new Map([...prior,...keys.map(key=>[key,{seq,startedAt}] as const)]));
    const audio=context.current;
    if(preferences.sound!=='off'&&audio?.state==='running'&&startedAt>=nextSound.current) {
      nextSound.current=startedAt+Math.max(soundInterval,play(audio,preferences.sound));
    }
  },[preferences.sound]);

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
    if(soundReady||preferences.sound==='off') return;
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
    if(!active||!arrivals.length) return;
    const shown=new Set(visible);
    const hits=arrivals.filter(signal=>shown.has(signal.instrumentId)&&!hiddenRules.has(signal.ruleId));
    if(!hits.length) return;
    highlight(hits.map(s=>s.instrumentId),hits[hits.length-1].seq);
  },[active,hiddenRules,highlight,visible]);

  useEffect(()=>{
    if(!highlights.size) return;
    const expires=Math.min(...Array.from(highlights.values(),highlight=>highlight.startedAt+highlightMs));
    const timer=setTimeout(()=>{
      const cutoff=performance.now()-highlightMs;
      setHighlights(current=>new Map([...current].filter(([,highlight])=>highlight.startedAt>cutoff)));
    },Math.max(0,expires-performance.now()));
    return ()=>clearTimeout(timer);
  },[highlights]);

  return {preferences,setPreferences,soundReady,enableSound,receive,highlights,highlight,
    preview:async(sound:Sound)=>{
      if(!await enableSound()||!context.current) return false;
      play(context.current,sound);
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
const candleHeights=[12,17,15,27,22,33,28,38,32,49,41,50];

export function SignalAlertSettings({alerts}:{alerts:SignalAlerts}) {
  const {preferences,setPreferences,preview}=alerts;
  const [previewError,setPreviewError]=useState(false);
  return <section className="settings-block signal-alert-settings" aria-labelledby="signal-alert-title">
    <div className="section-title"><h2 id="signal-alert-title">Уведомления скринера</h2></div>
    <div className="signal-alert-controls">
      <div className="fields"><label>Звуковой сигнал
        <select value={preferences.sound} onChange={event=>{
          setPreviewError(false);
          setPreferences(prev=>({...prev,sound:event.target.value as Preferences['sound']}));
        }}>
          {Object.entries(sounds).map(([key,sound])=><option value={key} key={key}>{sound.label}</option>)}
          <option value="off">Без звука</option>
        </select>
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

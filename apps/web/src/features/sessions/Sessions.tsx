import {useEffect,useMemo,useRef,useState} from 'react';
import {sessions,sessionTrack} from './schedule.ts';
import './sessions.css';

const zones=['Europe/Moscow','UTC','Europe/London','Europe/Berlin','Asia/Dubai','Asia/Tokyo','America/New_York','Australia/Sydney'];
const local=Intl.DateTimeFormat().resolvedOptions().timeZone;
const countdown=(ms:number)=>{
  const t=Math.max(0,Math.ceil(ms/1000));
  return [Math.floor(t/3600),Math.floor(t/60)%60,t%60].map(n=>String(n).padStart(2,'0')).join(':');
};
function Ring({value}:{value:number}){
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
    <circle cx="12" cy="12" r="10" opacity=".18"/><circle cx="12" cy="12" r="10" pathLength="100" strokeDasharray={value+' 100'} transform="rotate(-90 12 12)"/>
  </svg>;
}
export function Sessions(){
  const [now,tick]=useState(Date.now);
  const [zone,setZone]=useState(()=>{try{return localStorage.getItem('kontur.session.zone')||zones[0];}catch{return zones[0];}});
  const [sound,setSound]=useState(false);
  const audio=useRef<AudioContext|null>(null);
  const last=useRef(Date.now());
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000);
    return ()=>{clearInterval(timer);void audio.current?.close();};
  },[]);
  const time=useMemo(()=>new Intl.DateTimeFormat('ru-RU',{timeZone:[...zones,local].includes(zone)?zone:zones[0],hour:'2-digit',minute:'2-digit'}),[zone]);
  const all=sessions(now);
  const current=all.slice(0,4).filter(s=>s.active).sort((a,b)=>a.end-b.end);
  const lead=current[0]??all[0];
  const next=all.filter(s=>!s.active).sort((a,b)=>a.start-b.start)[0];
  useEffect(()=>{
    const ctx=audio.current;
    if(ctx&&sound&&all.some(s=>s.start-300000>last.current&&s.start-300000<=now&&s.start>now)){
      const osc=ctx.createOscillator(),gain=ctx.createGain();
      osc.frequency.value=740;gain.gain.value=.08;gain.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+.5);
      osc.connect(gain).connect(ctx.destination);osc.start();osc.stop(ctx.currentTime+.51);
    }
    last.current=now;
  },[now,sound]);
  return <div className="sessions"><button className="session-toggle" type="button" aria-label="Торговые сессии" popoverTarget="session-hours">
    <Ring value={lead.progress}/><span><b>{current.map(s=>s.name).join(' + ')||'Сессии'}</b>
    <small>{lead.progress}% · до конца {countdown(lead.end-now)}</small></span>⌄</button>
    <section id="session-hours" popover="auto" aria-label="Расписание торговых сессий">
      <header><strong>Торговые сессии</strong><time>{time.format(now)}</time></header>
      {all.map(s=><div key={s.name} className={'session-row '+(s.active?'open':s===next?'next':'')}>
        <Ring value={s.progress}/><span><b>{s.name}</b><small>{time.format(s.start)} – {time.format(s.end)}</small></span>
        <span>{s.active?'Идёт · '+s.progress+'%':(s===next?'Следующая · ':'')+new Date(s.start).toLocaleDateString('ru-RU',{timeZone:time.resolvedOptions().timeZone,weekday:'short'})}
        <small>{s.active?'До конца ':'Через '}{countdown((s.active?s.end:s.start)-now)}</small></span>
      </div>)}
      <div className="session-track">{sessionTrack(now).map((s,i)=><div key={i} data-index={s.index} style={{left:(s.start-now)/864000+'%',width:(s.end-s.start)/864000+'%',top:s.index*6}}/>)}</div>
      <footer>Сейчас <span>+12 ч</span> +24 ч</footer>
      <p>Регионы показывают часы активности крипторынка. Для NYSE учтены выходные и календарь биржи на 2026–2028 годы.</p>
      <label>Часовой пояс <select value={zone} onChange={e=>{setZone(e.target.value);try{localStorage.setItem('kontur.session.zone',e.target.value);}catch{}}}>
        {[...new Set([...zones,local])].map(z=><option key={z} value={z}>{z===zones[0]?'Москва · UTC+3':z}</option>)}</select></label>
      <label><input type="checkbox" checked={sound} onChange={e=>{
        if(e.target.checked){audio.current??=new AudioContext();void audio.current.resume();}
        setSound(e.target.checked);
      }}/> Звук за 5 минут до начала в этой вкладке</label>
    </section>
  </div>;
}

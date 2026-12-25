import {createContext,useContext,useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {exchangeName} from '../../../../../packages/contracts/src/exchanges.ts';
import {instrumentId,instrumentSchema} from '../../../../../packages/contracts/src/market.ts';
import {maxVatagaGroup,vatagaGroup} from '../../../../../packages/contracts/src/vataga.ts';
import {api,mutation} from '../../api.ts';
import {storage} from '../../storage.ts';
import logo from './vataga.png';
import './vataga.css';

type Mode='binance'|'source';
const groups=Array.from({length:maxVatagaGroup},(_,i)=>i+1);
const groupsKey='kontur.vataga.groups';
const modeKey='kontur.vataga.exchange';
function readGroups(){
  const saved=storage.getItem(groupsKey);
  if(saved)try{
    const value=JSON.parse(saved);
    const count=vatagaGroup.parse(value.count);
    const primary=vatagaGroup.safeParse(value.primary).data??1;
    return {count,primary:primary<=count?primary:1};
  }catch{/* Fall back to the original count-only preference. */}
  const count=vatagaGroup.safeParse(Number(storage.getItem('kontur.vataga.groupCount'))).data??4;
  return {count,primary:1};
}
type OpenGroup=(id:string,group:number,container:HTMLElement)=>void;
const Vataga=createContext<{
  mode:Mode;choose:(mode:Mode)=>void;busy:boolean;open:OpenGroup;
  count:number;primary:number;configure:(count:number,primary:number)=>void;
}|null>(null);

export function VatagaProvider({csrf,children}:{csrf:string;children:ReactNode}){
  const [mode,setMode]=useState<Mode>(()=>storage.getItem(modeKey)==='source'?'source':'binance');
  const [{count,primary},setGroups]=useState(readGroups);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState<{message:string;error:boolean;container:HTMLElement}>();
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  useEffect(()=>{
    function sync(event:StorageEvent){
      if(event.key===groupsKey||event.key===null)setGroups(readGroups());
      if(event.key===modeKey||event.key===null)setMode(storage.getItem(modeKey)==='source'?'source':'binance');
    }
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotice(undefined),notice.error?5000:2000);
    return ()=>clearTimeout(timer);
  },[notice]);
  function choose(next:Mode){
    setMode(next);
    storage.setItem(modeKey,next);
  }
  function configure(count:number,primary:number){
    const next={count,primary:primary<=count?primary:1};
    setGroups(next);
    storage.setItem(groupsKey,JSON.stringify(next));
  }
  async function open(id:string,group:number,container:HTMLElement){
    if(pending.current||group>count)return;
    const controller=new AbortController();
    pending.current=controller;
    setBusy(true);
    setNotice(undefined);
    const target=id.split(':')[2]+' · '+exchangeName(id)+' Futures · группа '+group;
    try{
      await api('vataga/open',{...mutation(csrf,'POST',{instrumentId:id,group}),
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])});
      setNotice({message:'Vataga приняла запрос · '+target,error:false,container});
    }catch(error){
      if(controller.signal.aborted)return;
      const message=error instanceof Error&&'status' in error?error.message:'Связь прервалась. Проверь инструмент в Vataga';
      setNotice({message,error:true,container});
    }finally{
      pending.current=null;
      setBusy(false);
    }
  }
  if(!['127.0.0.1','localhost','[::1]'].includes(location.hostname))return children;
  return <Vataga.Provider value={{mode,choose,busy,open,count,primary,configure}}>
    {children}
    {notice&&createPortal(<div className="vataga-notice" role={notice.error?'alert':'status'}>
      <img src={logo} width="18" height="18" alt=""/>{notice.message}
    </div>,notice.container)}
  </Vataga.Provider>;
}

export function useVatagaAvailable(){return useContext(Vataga)!==null;}

export function VatagaButton({id}:{id:string}){
  const link=useContext(Vataga);
  if(!link||!instrumentSchema.safeParse(id).success)return null;
  const ticker=id.split(':')[2];
  const target=link.mode==='source'?id:instrumentId('binance',ticker);
  return <GroupPicker key={id+':'+link.count} target={target} count={link.count} primary={link.primary} busy={link.busy} open={link.open}/>;
}

function GroupPicker({target,count,primary,busy,open}:{
  target:string;count:number;primary:number;busy:boolean;open:OpenGroup;
}){
  const popupId=useId();
  const trigger=useRef<HTMLButtonElement>(null);
  const popup=useRef<HTMLSpanElement>(null);
  const timer=useRef<ReturnType<typeof setTimeout>>(undefined);
  const [visible,setVisible]=useState(false);
  const ticker=target.split(':')[2],venue=exchangeName(target);
  function close(){
    clearTimeout(timer.current);
    popup.current?.hidePopover();
  }
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  useEffect(()=>{
    if(!visible)return;
    window.addEventListener('resize',close);
    window.addEventListener('scroll',close,true);
    return ()=>{
      window.removeEventListener('resize',close);
      window.removeEventListener('scroll',close,true);
    };
  },[visible]);
  function show(){
    clearTimeout(timer.current);
    const panel=popup.current,button=trigger.current;
    if(!panel||!button||button.disabled||panel.matches(':popover-open'))return;
    const rect=button.getBoundingClientRect();
    panel.showPopover();
    const left=rect.left+(rect.width-panel.offsetWidth)/2;
    panel.style.left=Math.max(6,Math.min(left,innerWidth-panel.offsetWidth-6))+'px';
    panel.style.top=(rect.bottom+panel.offsetHeight+10<=innerHeight?
      rect.bottom+4:rect.top-panel.offsetHeight-4)+'px';
  }
  function send(group:number){
    close();
    open(target,group,trigger.current?.closest('dialog')??document.body);
  }
  return <span className="vataga-picker" onClick={event=>event.stopPropagation()}
    onPointerEnter={event=>{
      clearTimeout(timer.current);
      if(count>1&&event.pointerType!=='touch')timer.current=setTimeout(show,140);
    }}
    onPointerLeave={()=>{
      clearTimeout(timer.current);
      timer.current=setTimeout(close,200);
    }}
    onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))close();}}>
    <button type="button" className="vataga-button" ref={trigger} disabled={busy}
      aria-controls={count>1?popupId:undefined} aria-expanded={count>1?visible:undefined}
      aria-label={`Открыть ${ticker} в Vataga · ${venue} Futures · группа ${primary}`}
      onFocus={event=>{if(event.currentTarget.matches(':focus-visible'))show();}} onClick={()=>send(primary)}>
      <img src={logo} width="16" height="16" alt="" draggable={false}/>
    </button>
    {count>1&&<span ref={popup} id={popupId} popover="auto" className="vataga-groups" role="group"
      style={{gridTemplateColumns:`repeat(${Math.min(6,count)}, minmax(32px,1fr))`}}
      aria-label="Группа окон Vataga" onToggle={event=>setVisible(event.currentTarget.matches(':popover-open'))}>
      <small>{ticker} · {venue}</small>
      {groups.slice(0,count).map(group=><button type="button" key={group} disabled={busy} aria-current={group===primary?true:undefined}
        aria-label={'Группа '+group} onClick={()=>send(group)}>{group}</button>)}
    </span>}
  </span>;
}

export function VatagaSettings(){
  const link=useContext(Vataga);
  if(!link)return null;
  return <section className="settings-block vataga-settings">
    <div className="section-title"><h2><img src={logo} width="22" height="22" alt=""/>Vataga.terminal</h2></div>
    <fieldset>
      <legend>Где открывать фьючерс</legend>
      {([
        ['binance','Binance Futures','Даже если сигнал пришёл с Bybit.'],
        ['source','Биржа инструмента','Для карточки Bybit откроется Bybit Futures, для Binance — Binance Futures.'],
      ] as const).map(([mode,title,help])=><label key={mode}>
        <input type="radio" name="vataga-exchange" checked={link.mode===mode} onChange={()=>link.choose(mode)}/>
        <span><strong>{title}</strong><small>{help}</small></span>
      </label>)}
    </fieldset>
    <fieldset>
      <legend>Группы окон</legend>
      <div className="vataga-fields">
        <label>Количество групп
          <select aria-label="Количество групп" value={link.count} onChange={event=>link.configure(Number(event.target.value),link.primary)}>
            {groups.map(n=><option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label>Группа по умолчанию
          <select aria-label="Группа по умолчанию" disabled={link.count===1} value={link.primary}
            onChange={event=>link.configure(link.count,Number(event.target.value))}>
            {groups.slice(0,link.count).map(n=><option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      <p>Клик по значку Vataga открывает тикер в группе {link.primary}.
        {link.count>1?' Для разового выбора наведи курсор на значок и нажми номер.':' Меню выбора скрыто.'}</p>
    </fieldset>
    <h3>Как связать окна</h3>
    <p>В Vataga включи «Настройки → Общие → Прочие → Интеграция приложений».
      Нажми правой кнопкой на заголовок каждого окна и выбери «Привязка к окну → Цвет».
      Назначь один номер всем стаканам и графикам, которые должны переключаться вместе.</p>
  </section>;
}

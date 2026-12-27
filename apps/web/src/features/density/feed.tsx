import {createContext,useCallback,useContext,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {densityDefaults,type DensityFeed,type DensityConfig,type DensityLevel} from '../../../../../packages/contracts/src/density.ts';
import {api} from '../../api.ts';
import {playTone} from '../../notification-audio.ts';
import {withTimeout} from '../../request-signal.ts';

type Alerts={open:(row:DensityLevel)=>void;sound:()=>boolean;desktop:boolean};
type View={config:DensityConfig;feed?:DensityFeed;lastGood?:DensityFeed;error?:string;signals?:Pick<Alerts,'open'>&{ids:string[];dismiss:(id:string)=>void}};
function desktopAlert(row:DensityLevel,open:Alerts['open']){
  try{
    if(!document.hidden||typeof Notification==='undefined'||Notification.permission!=='granted')return;
    const alert=new Notification(row.instrument.split(':')[2]+' · Плотность '+shortAmount.format(row.amount)+' USDT',{
      body:(row.side==='bid'?'Покупка':'Продажа')+' · '+row.price+' · Binance',tag:'density-'+row.id,silent:true,
    });
    alert.onclick=()=>{window.focus();alert.close();open(row);};
    return alert;
  }catch{return;}
}
const Context=createContext<View>({config:densityDefaults});
export const SelectedDensity=createContext<string|undefined>(undefined);
export const useDensities=()=>useContext(Context);
export const shortAmount=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1});
export function visibleLines(levels:DensityLevel[],id:string,limit:number,focus?:string){
  const found=levels.filter(l=>l.instrument===id).sort((a,b)=>
    Number(b.id===focus)-Number(a.id===focus)||b.score-a.score||Number(a.demoted)-Number(b.demoted)||a.distance-b.distance);
  const counts={bid:0,ask:0};
  return found.filter(l=>++counts[l.side]<=limit);
}
export function DensityProvider({config=densityDefaults,active,children,alerts}:{config?:DensityConfig;active:boolean;children:ReactNode;alerts:Alerts}){
  const handlers=useRef(alerts);
  useEffect(()=>{handlers.current=alerts;},[alerts]);
  const [ids,setIds]=useState<string[]>([]);
  const dismiss=useCallback((id:string)=>setIds(list=>list.filter(key=>key!==id)),[]);
  const [snapshot,setSnapshot]=useState<Omit<View,'config'>>({});
  const audio=useRef<AudioContext|null>(null);
  useEffect(()=>{
    if(!config.sound)return;
    function unlock(){
      try{audio.current??=new AudioContext();void audio.current.resume().catch(()=>{});}catch{/* Audio unavailable */}
    }
    if(navigator.userActivation?.hasBeenActive)unlock();
    window.addEventListener('pointerdown',unlock);window.addEventListener('keydown',unlock);
    return ()=>{
      window.removeEventListener('pointerdown',unlock);window.removeEventListener('keydown',unlock);
      void audio.current?.close();audio.current=null;
    };
  },[config.sound]);
  useEffect(()=>{
    setIds([]);
    if(!active||!config.enabled){setSnapshot({});return;}
    const controller=new AbortController();
    const near=new Set<string>();
    const last=new Map<string,number>();
    const seen=new Set<string>(),announced=new Map<string,number>();
    const desktop=new Map<string,Notification>();
    let waiting:string[]=[];
    let timer:ReturnType<typeof setTimeout>,initial=true,playingUntil=0,failures=0;
    function notify(feed:DensityFeed){
      const now=Date.now();
      if(config.arrival){
        const current=new Set(feed.levels.map(l=>l.id));
        const tracked=new Set([...current,...(feed.hidden??[]).map(l=>l.id)]);
        for(const [id,n] of desktop)if(!current.has(id)){n.close();desktop.delete(id);}
        for(const id of seen)if(!tracked.has(id))seen.delete(id);
        for(const [key,at] of announced)if(now-at>=config.arrivalCooldownSec*1000)announced.delete(key);
        const fresh=feed.levels.filter(row=>{
          if(seen.has(row.id))return false;
          seen.add(row.id);
          const key=row.instrument+'/'+row.side+'/'+row.price;
          if(announced.has(key))return false;
          announced.set(key,now);
          return !initial;
        }).sort((a,b)=>b.score-a.score);
        setIds(list=>[...list.filter(id=>current.has(id)),...fresh.map(l=>l.id)]);
        if(fresh.length&&config.arrivalSound&&now>=playingUntil&&handlers.current.sound())playingUntil=now+1000;
        if(handlers.current.desktop&&document.hidden){
          const live=new Map(feed.levels.map(row=>[row.id,row]));
          waiting=waiting.filter(id=>live.has(id));
          waiting.push(...fresh.map(row=>row.id));
          for(const id of waiting.splice(0,3)){
            const n=desktopAlert(live.get(id)!,r=>handlers.current.open(r));
            if(n)desktop.set(id,n);
          }
        }else waiting=[];
      }
      if(config.sound){
        const present=new Set<string>();
        for(const row of feed.levels){
          if(row.demoted)continue;
          const key=row.instrument+'/'+row.side+'/'+row.price;
          present.add(key);
          if(row.distance>config.approach*1.25)near.delete(key);
          if(row.distance>config.approach||near.has(key))continue;
          near.add(key);
          if(initial||now-(last.get(key)??0)<config.cooldownSec*1000)continue;
          last.set(key,now);
          if(now>=playingUntil&&audio.current?.state==='running'){
            playTone(audio.current,'double',config.volume/100);
            playingUntil=now+1000;
          }
        }
        for(const key of near)if(!present.has(key))near.delete(key);
        for(const [key,at] of last)if(now-at>config.cooldownSec*1000)last.delete(key);
      }
      initial=false;
    }
    let lastGood:DensityFeed|undefined;
    let paused=false,receivedAt=0;
    function pauseSignals(message?:string,reconnecting?:DensityFeed){
      failures=message?failures+1:0;
      setSnapshot({error:message,feed:reconnecting,lastGood:lastGood&&performance.now()-receivedAt<15000?lastGood:undefined});
      // IDs alone cannot display a stale toast. The next good feed filters
      // the queue against live levels before rendering it again.
      for(const n of desktop.values())n.close();
      desktop.clear();
    }
    async function read(){
      if(document.hidden&&(!lastGood||(!config.sound&&!(config.arrival&&(config.arrivalSound||handlers.current.desktop))))){
        paused=true;
        return;
      }
      try{
        const feed=await api<DensityFeed|null>('densities',{signal:withTimeout(controller.signal,4500)});
        if(controller.signal.aborted)return;
        if(!feed||!Array.isArray(feed.levels)){
          pauseSignals('Сервер доступен, но модуль плотностей не вернул данные. Повторяю запрос…');
          return;
        }
        if(feed.state==='reconnecting'){
          // The server can respond while the worker is rebuilding all books.
          // Never promote the previous list to live levels or forget already seen alerts.
          pauseSignals(undefined,{...feed,levels:[],hidden:[]});
          return;
        }
        failures=0;
        lastGood=feed;
        receivedAt=performance.now();
        setSnapshot({feed});
        // Notification failures must not clear a healthy book feed.
        try{notify(feed);}catch(error){console.warn('Ошибка оповещения о плотности',error);}
      }catch(error){
        if(controller.signal.aborted)return;
        const status=error instanceof Error&&'status' in error?error.status:undefined;
        pauseSignals(status?'Ошибка загрузки плотностей (HTTP '+status+'). Повторяю запрос…':
          'Сервер Скринера не ответил. Восстанавливаю связь…');
      }finally{
        const delay=failures?Math.min(3000,500*2**Math.min(failures-1,3)):
          document.hidden&&!config.sound&&!config.arrival?10000:1000;
        if(!controller.signal.aborted)timer=setTimeout(read,delay);
      }
    }
    function resume(){
      if(!document.hidden)waiting=[];
      if(paused&&!document.hidden){paused=false;void read();}
    }
    document.addEventListener('visibilitychange',resume);
    void read();
    return ()=>{document.removeEventListener('visibilitychange',resume);controller.abort();clearTimeout(timer);for(const n of desktop.values())n.close();};
  },[active,config]);
  return <Context.Provider value={{...snapshot,config,signals:{ids,dismiss,open:alerts.open}}}>{children}</Context.Provider>;
}
export function useDensityLines(instrument?:string){
  const {feed,config}=useDensities(),focus=useContext(SelectedDensity);
  const enabled=instrument&&config.enabled&&(config.overlays||focus)&&feed;
  return useMemo(()=>({focus,levels:enabled?visibleLines(enabled.levels,instrument!,config.lines,focus):[]}),
    [enabled,instrument,config.lines,focus]);
}

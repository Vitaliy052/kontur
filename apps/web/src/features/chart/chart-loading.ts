import {createContext,useCallback,useContext,useState} from 'react';

// IntersectionObserver still reports cards covered by a modal as visible.
export const ChartScreenActive=createContext(true);

export function useChartVisibility() {
  const [visible,setVisible]=useState(typeof IntersectionObserver==='undefined');
  const observe=useCallback((element:HTMLDivElement|null)=>{
    if(!element||typeof IntersectionObserver==='undefined')return;
    const observer=new IntersectionObserver(entries=>{
      const entry=entries.at(-1);
      if(entry)setVisible(entry.isIntersecting);
    });
    observer.observe(element);
    return ()=>observer.disconnect();
  },[]);
  const active=useContext(ChartScreenActive);
  return {visible:visible&&active,observe};
}

export const retryDelay=(failures:number)=>Math.min(8000,1000*2**(failures-1));

type Lane={active:number;waiting:(()=>void)[]};
const lanes=new Map<string,Lane>();

// Mirror the four history slots per exchange. Only advertise a queue
// while this browser actually holds the request back.
export async function loadVisibleChart<T>(id:string,signal:AbortSignal,status:(text:string)=>void,load:()=>Promise<T>,retry=false) {
  const venue=id.split(':')[0];
  let lane=lanes.get(venue);
  if(!lane){lane={active:0,waiting:[]};lanes.set(venue,lane);}
  const queue=lane;
  signal.throwIfAborted();
  if(queue.active<4) queue.active++;
  else {
    status('В очереди за свечами…');
    await new Promise<void>((resolve,reject)=>{
      const start=()=>{signal.removeEventListener('abort',cancel);resolve();};
      const cancel=()=>{
        queue.waiting.splice(queue.waiting.indexOf(start),1);
        reject(signal.reason);
      };
      signal.addEventListener('abort',cancel,{once:true});
      queue.waiting.push(start);
    });
  }
  const timer=setTimeout(()=>{if(!signal.aborted)status('Жду ответа сервера…');},1500);
  try {
    signal.throwIfAborted();
    status(retry?'Повторяю запрос…':'Загружаю свечи…');
    return await load();
  } finally {
    clearTimeout(timer);
    const start=queue.waiting.shift();
    if(start)start();else queue.active--;
  }
}

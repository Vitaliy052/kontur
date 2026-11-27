import type {IPaneApi,Time} from 'lightweight-charts';

const storageKey='kontur.chart.oi-share';
const combinedWeight=5.8;
const defaultShare=1.2/combinedWeight;
const subscribers=new Set<(share:number)=>void>();

function readShare() {
  try {
    const saved=Number(localStorage.getItem(storageKey));
    if(saved>0&&saved<1) return saved;
  } catch { /* The current page can still share the size. */ }
  return defaultShare;
}

let share=readShare();

export function syncOiPane(surface:HTMLElement,price:IPaneApi<Time>,oi:IPaneApi<Time>) {
  const ownShare=()=>oi.getStretchFactor()/(price.getStretchFactor()+oi.getStretchFactor());
  function apply(next:number) {
    const total=price.getStretchFactor()+oi.getStretchFactor();
    if(Math.abs(next-ownShare())<.000001) return;
    price.setStretchFactor(total*(1-next));
    oi.setStretchFactor(total*next);
  }
  price.setStretchFactor(combinedWeight*(1-share));
  oi.setStretchFactor(combinedWeight*share);
  subscribers.add(apply);
  let pointer:number|undefined;
  let scheduled=0;
  function publish() {
    const next=ownShare();
    if(!(next>0&&next<1)||Math.abs(next-share)<.000001) return;
    share=next;
    for(const subscriber of subscribers) if(subscriber!==apply) subscriber(share);
  }
  function start(event:PointerEvent) {
    const divider=price.getHTMLElement()?.closest('tr')?.nextElementSibling;
    if(event.button===0&&event.target instanceof Node&&divider?.contains(event.target)) pointer=event.pointerId;
  }
  function move(event:PointerEvent) {
    if(event.pointerId!==pointer||scheduled) return;
    scheduled=requestAnimationFrame(()=>{scheduled=0;publish();});
  }
  function end(event:PointerEvent) {
    if(event.pointerId!==pointer) return;
    pointer=undefined;
    cancelAnimationFrame(scheduled);
    scheduled=requestAnimationFrame(()=>{
      scheduled=0;
      publish();
      try {localStorage.setItem(storageKey,String(share));}
      catch { /* The shared size remains available while the page is open. */ }
    });
  }
  surface.addEventListener('pointerdown',start,true);
  window.addEventListener('pointermove',move,true);
  window.addEventListener('pointerup',end,true);
  window.addEventListener('pointercancel',end,true);
  return ()=>{
    subscribers.delete(apply);
    cancelAnimationFrame(scheduled);
    surface.removeEventListener('pointerdown',start,true);
    window.removeEventListener('pointermove',move,true);
    window.removeEventListener('pointerup',end,true);
    window.removeEventListener('pointercancel',end,true);
  };
}

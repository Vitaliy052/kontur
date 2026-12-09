import type {IChartApi} from 'lightweight-charts';
import './crosshair.css';

export function bindChartCrosshair(host:HTMLElement,chart:IChartApi) {
  const overlay=document.createElement('div');
  overlay.className='chart-crosshair';
  overlay.setAttribute('aria-hidden','true');
  overlay.hidden=true;
  for(const part of ['vertical','horizontal','center']) {
    const element=document.createElement('span');
    element.className='chart-crosshair-'+part;
    overlay.append(element);
  }
  host.append(overlay);

  const panes=chart.panes();
  const scale=chart.timeScale();
  const listeners=new AbortController();
  const options={capture:true,passive:true,signal:listeners.signal};
  let latest:PointerEvent|undefined;
  let frame:number|undefined;
  let bounds:{left:number;top:number;width:number;height:number}|undefined;

  function hide() {
    latest=undefined;
    if(frame!==undefined) cancelAnimationFrame(frame);
    frame=undefined;
    if(overlay.hidden) return;
    overlay.hidden=true;
    host.classList.remove('chart-crosshair-active');
  }

  function draw() {
    frame=undefined;
    const event=latest;
    latest=undefined;
    if(!event) return;

    const rows=panes.map(pane=>pane.getHTMLElement()?.getBoundingClientRect());
    const first=rows[0];
    const last=rows.at(-1);
    if(!first||!last||!rows.some(row=>row&&event.clientY>=row.top&&event.clientY<row.bottom)) {
      hide();
      return;
    }

    const left=first.left+chart.priceScale('left',0).width();
    const width=scale.width();
    const x=event.clientX-left;
    if(x<0||x>=width) {
      hide();
      return;
    }
    const area=host.getBoundingClientRect();
    const next={left:left-area.left,top:first.top-area.top,width,height:last.bottom-first.top};
    if(!bounds||bounds.left!==next.left||bounds.top!==next.top||bounds.width!==next.width||bounds.height!==next.height) {
      bounds=next;
      overlay.style.left=next.left+'px';
      overlay.style.top=next.top+'px';
      overlay.style.width=next.width+'px';
      overlay.style.height=next.height+'px';
    }
    overlay.style.setProperty('--crosshair-x',x+'px');
    overlay.style.setProperty('--crosshair-y',(event.clientY-first.top)+'px');
    if(overlay.hidden) {
      overlay.hidden=false;
      host.classList.add('chart-crosshair-active');
    }
  }

  function move(event:PointerEvent) {
    if(event.pointerType!=='mouse'||(event.buttons&4)||(event.target instanceof Element&&event.target.closest('a'))) {
      hide();
      return;
    }
    // Pointer input may arrive more often than the display can present it.
    latest=event;
    frame??=requestAnimationFrame(draw);
  }

  for(const type of ['pointerenter','pointermove','pointerdown','pointerup'] as const) host.addEventListener(type,move,options);
  for(const type of ['pointerleave','pointercancel'] as const) host.addEventListener(type,hide,options);
  window.addEventListener('blur',hide,options);
  return ()=>{
    listeners.abort();
    hide();
    overlay.remove();
  };
}

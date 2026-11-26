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
  const listeners=new AbortController();
  const options={capture:true,passive:true,signal:listeners.signal};

  function hide() {
    overlay.hidden=true;
    host.classList.remove('chart-crosshair-active');
  }

  function move(event:PointerEvent) {
    if(event.pointerType!=='mouse'||(event.buttons&4)||(event.target instanceof Element&&event.target.closest('a'))) {
      hide();
      return;
    }
    const rows=panes.map(pane=>pane.getHTMLElement()?.getBoundingClientRect());
    const first=rows[0];
    const last=rows.at(-1);
    if(!first||!last||!rows.some(row=>row&&event.clientY>=row.top&&event.clientY<row.bottom)) {
      hide();
      return;
    }

    const left=first.left+chart.priceScale('left',0).width();
    const width=chart.timeScale().width();
    const x=event.clientX-left;
    if(x<0||x>=width) {
      hide();
      return;
    }
    const area=host.getBoundingClientRect();
    overlay.style.left=(left-area.left)+'px';
    overlay.style.top=(first.top-area.top)+'px';
    overlay.style.width=width+'px';
    overlay.style.height=(last.bottom-first.top)+'px';
    overlay.style.setProperty('--crosshair-x',x+'px');
    overlay.style.setProperty('--crosshair-y',(event.clientY-first.top)+'px');
    overlay.hidden=false;
    host.classList.add('chart-crosshair-active');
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

import {chartPreferences} from './Layouts.tsx';
import {priceChangeLabel} from './price-ruler.ts';
import type {IChartApi,ISeriesApi} from 'lightweight-charts';
import './crosshair.css';

const volumeFormat=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});

export function bindChartCrosshair(host:HTMLElement,chart:IChartApi,candles:ISeriesApi<'Candlestick'>,volumes:ISeriesApi<'Histogram'>,
  currentPrice:()=>number,timeAt:(x:number)=>number|null,xAt:(time:number)=>number|null) {
  const overlay=document.createElement('div');
  overlay.className='chart-crosshair';
  overlay.setAttribute('aria-hidden','true');
  overlay.hidden=true;
  for(const part of ['vertical','horizontal','center']) {
    const element=document.createElement('span');
    element.className='chart-crosshair-'+part;
    overlay.append(element);
  }
  const delta=document.createElement('span');
  delta.className='cursor-percent';
  const volume=document.createElement('span');
  volume.className='cursor-volume';
  volume.hidden=true;
  overlay.append(delta,volume);
  host.append(overlay);
  const group=host.closest('.workspace-plots');
  const guide=document.createElement('i');
  guide.className='sibling-crosshair';
  guide.hidden=true;
  if(group)host.append(guide);
  function sync(at:number|null){
    group?.dispatchEvent(new CustomEvent('kontur-crosshair',{detail:{at,host}}));
  }

  const panes=chart.panes();
  const scale=chart.timeScale();
  const listeners=new AbortController();
  const options={capture:true,passive:true,signal:listeners.signal};
  let latest:PointerEvent|undefined;
  let frame:number|undefined;
  let bounds:{left:number;top:number;width:number;height:number}|undefined;

  group?.addEventListener('kontur-crosshair',event=>{
    const data=(event as CustomEvent).detail;
    const x=data.host===host||data.at==null?null:xAt(data.at);
    guide.hidden=x==null||x<0||x>=scale.width();
    if(!guide.hidden)guide.style.left=x+'px';
  },options);
  let hover:PointerEvent|undefined;
  function refresh(){
    if(hover&&!overlay.hidden&&!latest){latest=hover;frame??=requestAnimationFrame(draw);}
  }
  candles.subscribeDataChanged(refresh);
  scale.subscribeVisibleLogicalRangeChange(refresh);
  function hide() {
    hover=undefined;
    latest=undefined;
    if(frame!==undefined) cancelAnimationFrame(frame);
    frame=undefined;
    if(overlay.hidden) return;
    sync(null);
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
    const pane=rows[candles.getPane().paneIndex()];
    const measuring=Boolean(event.buttons&4)&&host.hasPointerCapture(event.pointerId);
    const clientY=measuring&&pane?Math.max(pane.top,Math.min(event.clientY,pane.bottom-1)):event.clientY;
    if(!first||!last||!rows.some(row=>row&&clientY>=row.top&&clientY<row.bottom)) {
      hide();
      return;
    }

    const left=first.left+chart.priceScale('left',0).width();
    const width=scale.width();
    const x=measuring?Math.max(0,Math.min(event.clientX-left,width-1)):event.clientX-left;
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
    hover=event;
    const y=clientY-first.top;
    const price=pane&&event.clientY>=pane.top&&event.clientY<pane.bottom?candles.coordinateToPrice(event.clientY-pane.top):null;
    const current=currentPrice();
    delta.hidden=measuring||!chartPreferences().percent||price==null||!(current>0);
    if(price!==null&&!delta.hidden){
      delta.textContent=priceChangeLabel(current,price);
      delta.style.left=Math.max(0,x+78>width?x-74:x+8)+'px';
      delta.style.top=(y<=19?y+5:y-19)+'px';
      delta.style.color=price>=current?'var(--positive,#41d5a7)':'var(--negative,#ef6373)';
    }
    const index=measuring?null:scale.coordinateToLogical(x);
    const bar=index===null?null:volumes.dataByIndex(Math.round(index));
    const amount=bar&&'value' in bar?bar.value:null;
    volume.hidden=true;
    if(pane&&typeof amount==='number'&&Number.isFinite(amount)){
      volume.hidden=false;
      volume.textContent=volumeFormat.format(amount)+' USDT';
      volume.style.left=Math.max(48,Math.min(x,width-48))+'px';
      volume.style.top=(pane.bottom-first.top-21)+'px';
    }
    if(group)sync(chartPreferences().sync?timeAt(x):null);
    overlay.style.setProperty('--crosshair-x',x+'px');
    overlay.style.setProperty('--crosshair-y',y+'px');
    if(overlay.hidden) {
      overlay.hidden=false;
      host.classList.add('chart-crosshair-active');
    }
  }

  function move(event:PointerEvent) {
    if(event.pointerType!=='mouse'||(event.target instanceof Element&&event.target.closest('a'))) {
      hide();
      return;
    }
    // Pointer input may arrive more often than the display can present it.
    if(event.buttons&4)delta.hidden=volume.hidden=true;
    latest=event;
    frame??=requestAnimationFrame(draw);
  }

  for(const type of ['pointerenter','pointermove','pointerdown','pointerup'] as const) host.addEventListener(type,move,options);
  for(const type of ['pointerleave','pointercancel'] as const) host.addEventListener(type,hide,options);
  window.addEventListener('blur',hide,options);
  return ()=>{
    listeners.abort();
    hide();
    candles.unsubscribeDataChanged(refresh);
    scale.unsubscribeVisibleLogicalRangeChange(refresh);
    guide.remove();
    overlay.remove();
  };
}

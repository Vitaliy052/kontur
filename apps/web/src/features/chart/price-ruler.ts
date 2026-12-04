import type {Bar} from '../../../../../packages/contracts/src/market.ts';

type Point={x:number;y:number};
type Plot={left:number;top:number;width:number;height:number};
export type PriceMeasurement={from:Point;to:Point;label:string;elapsed:string;turnover:string;direction:'up'|'down'|'flat';labelLeft:number;labelTop:number};

const percent=new Intl.NumberFormat('ru-RU',{style:'percent',signDisplay:'exceptZero',minimumFractionDigits:2,maximumFractionDigits:2});
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
export const priceChangeLabel=(start:number,end:number)=>percent.format((end-start)/start);
export function elapsedLabel(start:number,end:number) {
  const minutes=Math.floor(Math.abs(end-start)/60_000);
  const hours=Math.floor(minutes/60),remaining=minutes%60;
  if(!hours) return remaining+' мин';
  return hours+' ч'+(remaining?' '+remaining+' мин':'');
}

export function rangeTurnover(bars:readonly Pick<Bar,'openAt'|'turnover'>[],start:number,end:number) {
  if(!Number.isFinite(start)||!Number.isFinite(end))return null;
  const from=Math.min(start,end),to=Math.max(start,end);
  let total:number|null=null;
  for(const bar of bars) {
    if(bar.openAt<from) continue;
    if(bar.openAt>to) break;
    const amount=Number(bar.turnover);
    if(bar.turnover&&Number.isFinite(amount)&&amount>=0) total=(total??0)+amount;
  }
  return total;
}

export function bindPriceRuler(host:HTMLElement,plotBounds:()=>Plot|null,
    priceAt:(y:number)=>number|null,yAt:(price:number)=>number|null,timeAt:(x:number)=>number|null,xAt:(time:number)=>number|null,
    turnoverBetween:(fromX:number,toX:number)=>number|null,show:(measurement:PriceMeasurement|null)=>void) {
  let active:{id:number;price:number;time:number}|null=null;
  const listeners=new AbortController();
  const capture={capture:true,signal:listeners.signal};
  const clamp=(value:number,extent:number)=>Math.min(Math.max(0,value),extent);

  function end() {
    if(!active) return;
    const {id}=active;
    active=null;
    if(host.hasPointerCapture(id)) host.releasePointerCapture(id);
    show(null);
  }
  function draw(plot:Plot,x:number,y:number) {
    if(!active) return;
    const area=host.getBoundingClientRect();
    const offsetX=plot.left-area.left;
    const offsetY=plot.top-area.top;
    const startX=xAt(active.time);
    const startY=yAt(active.price);
    const endPrice=priceAt(y);
    const endTime=timeAt(x);
    if(startX===null||startY===null||endPrice===null||endTime===null||!Number.isFinite(endPrice)) return;
    const to={x:offsetX+x,y:offsetY+y};
    const from={x:offsetX+clamp(startX,plot.width),y:offsetY+clamp(startY,plot.height)};
    const top=Math.min(from.y,to.y)-offsetY;
    const margin=Math.min(105,plot.width/2);
    const turnover=turnoverBetween(startX,x);
    show({from,to,
      label:priceChangeLabel(active.price,endPrice),
      elapsed:elapsedLabel(active.time,endTime),
      turnover:turnover===null?'—':compact.format(turnover),
      direction:endPrice>active.price?'up':endPrice<active.price?'down':'flat',
      labelLeft:Math.max(offsetX+margin,Math.min((from.x+to.x)/2,offsetX+plot.width-margin)),
      labelTop:offsetY+(top>=26?top-25:top+4),
    });
  }

  host.addEventListener('pointerdown',event=>{
    if(event.button!==1||event.pointerType!=='mouse') return;
    const plot=plotBounds();
    if(!plot) return;
    const x=event.clientX-plot.left;
    const y=event.clientY-plot.top;
    if(x<0||x>plot.width||y<0||y>plot.height) return;
    event.preventDefault();
    event.stopPropagation();
    const price=priceAt(y);
    const time=timeAt(x);
    if(price===null||price<=0||time===null||!Number.isFinite(price)) return;
    active={id:event.pointerId,price,time};
    host.setPointerCapture(event.pointerId);
    draw(plot,x,y);
  },capture);

  host.addEventListener('pointermove',event=>{
    if(event.pointerId!==active?.id) return;
    if(!(event.buttons&4)) return end();
    event.stopPropagation();
    const plot=plotBounds();
    if(plot) draw(plot,clamp(event.clientX-plot.left,plot.width),clamp(event.clientY-plot.top,plot.height));
  },capture);
  for(const type of ['pointerup','pointercancel','lostpointercapture'] as const) {
    host.addEventListener(type,event=>{if(event.pointerId===active?.id) end();},capture);
  }
  // Native middle clicks can start browser autoscroll even when the chart has no data yet.
  for(const type of ['mousedown','auxclick'] as const) {
    host.addEventListener(type,event=>{if(event.button===1) event.preventDefault();},capture);
  }
  window.addEventListener('blur',end,{signal:listeners.signal});
  return ()=>{listeners.abort();end();};
}

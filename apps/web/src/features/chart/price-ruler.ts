type Point={x:number;y:number};
type Plot={left:number;top:number;width:number;height:number};
export type PriceMeasurement={from:Point;to:Point;label:string;elapsed:string;direction:'up'|'down'|'flat';labelLeft:number;labelTop:number};

const percent=new Intl.NumberFormat('ru-RU',{style:'percent',signDisplay:'exceptZero',minimumFractionDigits:2,maximumFractionDigits:2});
export const priceChangeLabel=(start:number,end:number)=>percent.format((end-start)/start);
export function elapsedLabel(start:number,end:number) {
  let remaining=Math.floor(Math.abs(end-start)/1000);
  const parts:string[]=[];
  for(const [size,suffix] of [[86400,'д'],[3600,'ч'],[60,'мин'],[1,'с']] as const) {
    const count=Math.floor(remaining/size);
    if(count) parts.push(count+' '+suffix);
    remaining%=size;
  }
  return parts.join(' ')||'0 с';
}

export function bindPriceRuler(host:HTMLElement,plotBounds:()=>Plot|null,
    priceAt:(y:number)=>number|null,yAt:(price:number)=>number|null,timeAt:(x:number)=>number|null,xAt:(time:number)=>number|null,
    show:(measurement:PriceMeasurement|null)=>void) {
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
    const margin=Math.min(80,plot.width/2);
    show({from,to,
      label:priceChangeLabel(active.price,endPrice),
      elapsed:elapsedLabel(active.time,endTime),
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

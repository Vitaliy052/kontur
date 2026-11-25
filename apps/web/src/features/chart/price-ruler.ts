type Point={x:number;y:number};
type Plot={left:number;top:number;width:number;height:number};
export type PriceMeasurement={from:Point;to:Point;label:string;direction:'up'|'down'|'flat';labelLeft:number;labelTop:number};

const percent=new Intl.NumberFormat('ru-RU',{style:'percent',signDisplay:'exceptZero',minimumFractionDigits:2,maximumFractionDigits:2});
export const priceChangeLabel=(start:number,end:number)=>percent.format((end-start)/start);

export function bindPriceRuler(host:HTMLElement,plotBounds:()=>Plot|null,
    priceAt:(y:number)=>number|null,yAt:(price:number)=>number|null,
    show:(measurement:PriceMeasurement|null)=>void) {
  let active:{id:number;x:number;price:number}|null=null;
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
    const startY=yAt(active.price);
    const endPrice=priceAt(y);
    if(startY===null||endPrice===null||!Number.isFinite(endPrice)) return;
    const to={x:offsetX+x,y:offsetY+y};
    show({from:{x:active.x,y:offsetY+clamp(startY,plot.height)},to,
      label:priceChangeLabel(active.price,endPrice),
      direction:endPrice>active.price?'up':endPrice<active.price?'down':'flat',
      labelLeft:Math.max(6,Math.min(to.x+10,offsetX+plot.width-88)),
      labelTop:offsetY+(y>=30?y-27:y+9),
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
    if(price===null||price<=0||!Number.isFinite(price)) return;
    const area=host.getBoundingClientRect();
    active={id:event.pointerId,price,x:event.clientX-area.left};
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

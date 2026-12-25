import type {IPrimitivePaneRenderer,ISeriesPrimitive} from 'lightweight-charts';
import type {DensityLevel} from '../../../../../packages/contracts/src/density.ts';
import {shortAmount} from './feed.tsx';

export function densityLayer(xAt:(time:number)=>number|null,yAt:(price:number)=>number|null,
  palette:()=>{up:string;down:string;background:string},format:(price:number)=>string){
  let levels:DensityLevel[]=[],focus:string|undefined,redraw:(()=>void)|undefined;
  const color=(l:DensityLevel)=>l.side==='bid'?palette().up:palette().down;
  const renderer:IPrimitivePaneRenderer={
    draw(target){
      if(!levels.length)return;
      target.useMediaCoordinateSpace(({context:ctx,mediaSize:{width,height}})=>{
        const slots:number[]=[];
        ctx.save();ctx.textBaseline='middle';ctx.font='600 11px system-ui';
        for(const row of levels){
          const y=yAt(row.price),x=xAt(row.since);
          if(y===null||x===null||y<0||y>height||x>width)continue;
          ctx.strokeStyle=color(row);ctx.lineWidth=(row.refills?2.5:1)+(row.id===focus?1:0);
          ctx.setLineDash(row.demoted?[3,4]:[]);
          const start=Math.max(0,x),baseline=Math.round(y)+.5;
          const guide=Math.max(0,width-Math.min(width*.55,180));
          // The solid segment starts at detection. Extend the label with a dotted leader for young levels.
          if(start>guide){
            ctx.save();ctx.setLineDash([3,3]);ctx.lineWidth=1;ctx.beginPath();
            ctx.moveTo(guide,baseline);ctx.lineTo(start,baseline);ctx.stroke();ctx.restore();
          }
          ctx.beginPath();ctx.moveTo(start,baseline);ctx.lineTo(width,baseline);ctx.stroke();
          const label=shortAmount.format(row.amount);
          const size=Math.ceil(ctx.measureText(label).width)+9;
          const left=Math.max(0,width-size-Math.min(55,width*.16));
          let cy=Math.max(8,Math.min(height-8,y));
          for(let offset=0;offset<=levels.length;offset++){
            const t=cy+(offset%2?1:-1)*Math.ceil(offset/2)*16;
            if(t>=8&&t<=height-8&&slots.every(slot=>Math.abs(t-slot)>=15)){cy=t;break;}
          }
          if(slots.some(slot=>Math.abs(cy-slot)<15))continue;
          slots.push(cy);
          if(Math.abs(cy-y)>5){
            ctx.beginPath();ctx.moveTo(left+size,cy);ctx.lineTo(width-2,y);ctx.stroke();
          }
          ctx.fillStyle=palette().background;ctx.fillRect(left,cy-7,size,14);
          ctx.fillStyle=color(row);ctx.fillText(label,left+4,cy);
        }
        ctx.restore();
      });
    },
  };
  const views=[{renderer:()=>renderer}];
  const primitive:ISeriesPrimitive={
    attached:({requestUpdate})=>{redraw=requestUpdate;},detached:()=>{redraw=undefined;},paneViews:()=>views,
    priceAxisViews:()=>levels.filter(l=>l.id===focus).map(l=>({
      coordinate:()=>yAt(l.price)??-1,text:()=>format(l.price),textColor:()=>palette().background,backColor:()=>color(l),
    })),
    autoscaleInfo:()=>{
      const selected=levels.find(l=>l.id===focus);
      return selected?{priceRange:{minValue:selected.price,maxValue:selected.price}}:null;
    },
  };
  return {primitive,update(next:DensityLevel[],selected?:string){
    const changed=levels.length||next.length;
    levels=next;focus=selected;
    if(changed)redraw?.();
  }};
}

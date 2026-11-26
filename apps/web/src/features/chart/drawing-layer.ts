import type {IPrimitivePaneRenderer,ISeriesPrimitive} from 'lightweight-charts';
import {drawingColors} from './annotations.ts';
import type {Coordinate,Drawing,DrawingDraft} from './annotations.ts';

type Pixel={x:number;y:number};
type Shape={drawing:Drawing;from:Pixel;to:Pixel};

function distance(shape:Shape,x:number,y:number) {
  const {from,to,drawing}=shape;
  const dx=to.x-from.x,dy=to.y-from.y;
  if(drawing.value.kind==='rectangle') {
    const left=Math.min(from.x,to.x),right=Math.max(from.x,to.x);
    const top=Math.min(from.y,to.y),bottom=Math.max(from.y,to.y);
    if(x>=left&&x<=right&&y>=top&&y<=bottom) return 7;
    return Math.hypot(Math.max(left-x,0,x-right),Math.max(top-y,0,y-bottom));
  }
  const length=dx*dx+dy*dy;
  const t=length?Math.max(0,Math.min(1,((x-from.x)*dx+(y-from.y)*dy)/length)):0;
  return Math.hypot(x-from.x-t*dx,y-from.y-t*dy);
}

export function createDrawingLayer(project:(p:Coordinate)=>Pixel|null,priceY:(price:string)=>number|null,rightEdge:()=>number) {
  let drawings:Drawing[]=[];
  let redraw:(()=>void)|undefined;
  let draft:DrawingDraft|undefined;
  let cursor:Pixel|null=null;
  function shapes(width:number):Shape[] {
    return drawings.flatMap(drawing=>{
      const value=drawing.value;
      if(value.kind==='level') {
        const y=priceY(value.price);
        return y===null?[]:[{drawing,from:{x:0,y},to:{x:width,y}}];
      }
      const from=project(value.from);
      if(value.kind==='ray') return from&&from.x<=width?[{drawing,from,to:{x:width,y:from.y}}]:[];
      const to=project(value.to);
      return from&&to?[{drawing,from,to}]:[];
    });
  }
  const renderer:IPrimitivePaneRenderer={
    draw(target) {
      if(!drawings.length&&(!draft||!cursor)) return;
      target.useMediaCoordinateSpace(({context,mediaSize})=>{
        const right=Math.min(mediaSize.width,rightEdge());
        if(right<=0) return;
        context.save();
        context.beginPath();
        context.rect(0,0,right,mediaSize.height);
        context.clip();
        context.lineWidth=2;
        function paint(from:Pixel,to:Pixel,color:string,rectangle:boolean) {
          context.strokeStyle=color;
          if(rectangle) {
            const width=to.x-from.x,height=to.y-from.y;
            context.fillStyle=color;
            const alpha=context.globalAlpha;
            context.globalAlpha=.13;
            context.fillRect(from.x,from.y,width,height);
            context.globalAlpha=alpha;
            context.strokeRect(from.x,from.y,width,height);
          } else {
            context.beginPath();
            context.moveTo(from.x,from.y);
            context.lineTo(to.x,to.y);
            context.stroke();
          }
        }
        for(const {drawing,from,to} of shapes(right)) {
          paint(from,to,drawingColors[drawing.value.color??'white'],drawing.value.kind==='rectangle');
        }
        if(draft&&cursor&&cursor.x<=right) {
          const color=drawingColors[draft.color];
          context.globalAlpha=.72;
          const anchor=draft.from?project(draft.from):null;
          if(draft.kind==='ray') paint(cursor,{x:right,y:cursor.y},color,false);
          else if(anchor) paint(anchor,cursor,color,draft.kind==='rectangle');
          context.fillStyle=color;
          context.beginPath();
          context.arc(cursor.x,cursor.y,3,0,Math.PI*2);
          context.fill();
        }
        context.restore();
      });
    },
  };
  const views=[{renderer:()=>renderer}];
  const primitive:ISeriesPrimitive={paneViews:()=>views,attached:({requestUpdate})=>{redraw=requestUpdate;},detached:()=>{redraw=undefined;}};
  return {
    primitive,
    update(next:Drawing[]) {drawings=next;redraw?.();},
    preview(next:DrawingDraft|undefined,point:Pixel|null) {
      const changed=Boolean(draft&&cursor||next&&point);
      draft=next;cursor=point;
      if(changed) redraw?.();
    },
    hit(x:number,y:number) {
      const right=rightEdge();
      if(x<0||x>right||y<0) return undefined;
      let closest=8,target:Drawing|undefined;
      for(const shape of shapes(right)) {
        const gap=distance(shape,x,y);
        if(gap<=closest) {closest=gap;target=shape.drawing;}
      }
      return target;
    },
  };
}

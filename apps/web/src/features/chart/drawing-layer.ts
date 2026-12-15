import type {IPrimitivePaneRenderer,ISeriesPrimitive} from 'lightweight-charts';
import {chartPalettes} from '../../theme.tsx';
import type {Annotation,Coordinate,Drawing,DrawingColor,DrawingDraft} from './annotations.ts';

type Pixel={x:number;y:number};
type Shape={drawing:Drawing;from:Pixel;to:Pixel};
type DrawingTarget=Shape&{part:'body'|'from'|'to'};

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
function targetAt(shapes:Shape[],point:Pixel|null,right:number) {
  if(!point||point.x<0||point.x>right||point.y<0) return undefined;
  let closest=8,target:DrawingTarget|undefined;
  for(const shape of shapes) {
    if(shape.drawing.value.kind!=='trend') continue;
    const radius=Math.min(8,Math.hypot(shape.to.x-shape.from.x,shape.to.y-shape.from.y)/3);
    for(const part of ['from','to'] as const) {
      const {x,y}=shape[part];
      if(x<0||x>right||y<0) continue;
      const gap=Math.hypot(x-point.x,y-point.y);
      if(gap<=radius&&gap<=closest) {closest=gap;target={...shape,part};}
    }
  }
  if(target) return target;
  for(const shape of shapes) {
    const gap=distance(shape,point.x,point.y);
    if(gap<=closest) {closest=gap;target={...shape,part:'body'};}
  }
  return target;
}

export function translateDrawing(target:DrawingTarget,dx:number,dy:number,timeAt:(x:number)=>number|null,priceAt:(y:number)=>string|null):Annotation|null {
  const {drawing,part}=target;
  const value=drawing.value;
  if(value.kind==='level') {
    const price=dy===0?value.price:priceAt(target.from.y+dy);
    return price===null?null:{...value,price};
  }
  function move(point:Coordinate,projected:Pixel) {
    const time=dx===0?point.time:timeAt(projected.x+dx);
    const price=dy===0?point.price:priceAt(projected.y+dy);
    return time===null||price===null?null:{time,price};
  }
  const from=part==='to'?value.from:move(value.from,target.from);
  if(!from) return null;
  if(value.kind==='ray') return {...value,from};
  const to=part==='from'?value.to:move(value.to,target.to);
  if(!to||from.time===to.time||(value.kind==='rectangle'&&Number(from.price)===Number(to.price))) return null;
  return {...value,from,to};
}

export function createDrawingLayer(project:(p:Coordinate)=>Pixel|null,priceY:(price:string)=>number|null,rightEdge:()=>number,
  colors:()=>Record<DrawingColor,string>=()=>chartPalettes.dark.drawings) {
  let drawings:Drawing[]=[];
  const previews=new Map<string,Drawing>();
  let redraw:(()=>void)|undefined;
  let draft:DrawingDraft|undefined;
  let cursor:Pixel|null=null;
  let hoveredId:string|undefined;
  function shapes(width:number):Shape[] {
    return drawings.flatMap(original=>{
      const drawing=previews.get(original.id)??original;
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
        function paint(from:Pixel,to:Pixel,color:string,rectangle:boolean,hovered=false) {
          context.lineWidth=hovered?3.5:2;
          context.strokeStyle=color;
          if(rectangle) {
            const width=to.x-from.x,height=to.y-from.y;
            context.fillStyle=color;
            const alpha=context.globalAlpha;
            context.globalAlpha=hovered?.23:.13;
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
        const visibleShapes=shapes(right);
        hoveredId=draft?undefined:targetAt(visibleShapes,cursor,right)?.drawing.id;
        for(const {drawing,from,to} of visibleShapes) {
          const color=colors()[drawing.value.color??'white'];
          const active=drawing.id===hoveredId||previews.has(drawing.id);
          paint(from,to,color,drawing.value.kind==='rectangle',active);
          if(!active||(drawing.value.kind!=='ray'&&drawing.value.kind!=='trend')) continue;
          context.fillStyle=color;
          for(const point of drawing.value.kind==='ray'?[from]:[from,to]) {
            context.beginPath();
            context.arc(point.x,point.y,4,0,Math.PI*2);
            context.fill();
          }
        }
        if(draft&&cursor&&cursor.x<=right) {
          const color=colors()[draft.color];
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
  function hitTarget(x:number,y:number) {
    const right=rightEdge();
    return targetAt(shapes(right),{x,y},right);
  }
  return {
    primitive,
    update(next:Drawing[]) {
      drawings=next;
      for(const [id,drawing] of previews) {
        if(!next.some(current=>current.id===id&&current.version===drawing.version)) previews.delete(id);
      }
      redraw?.();
    },
    preview(drawing:Drawing,value:Annotation|null) {
      if(value) previews.set(drawing.id,{...drawing,value});
      else previews.delete(drawing.id);
      redraw?.();
    },
    pointer(next:DrawingDraft|undefined,point:Pixel|null) {
      const right=rightEdge();
      const target=!next&&point?targetAt(shapes(right),point,right):undefined;
      const hover=target?.drawing.id;
      const changed=hover!==hoveredId||Boolean(draft&&cursor||next&&point);
      draft=next;cursor=point;
      hoveredId=hover;
      if(changed) redraw?.();
      return target;
    },
    hit(x:number,y:number) {
      return hitTarget(x,y)?.drawing;
    },
    hitTarget,
  };
}

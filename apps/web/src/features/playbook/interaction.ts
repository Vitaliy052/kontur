import type {PointerEvent,MouseEvent} from 'react';
import {createDrawingLayer,translateDrawing} from '../chart/drawing-layer.ts';
import type {Annotation,Coordinate,DrawingColor} from '../chart/annotations.ts';
import type {DrawingControls} from '../chart/DrawingTools.tsx';
import {clamp,type Range,type View} from './timeline.ts';

type Point={x:number;y:number};
type Target=NonNullable<ReturnType<ReturnType<typeof createDrawingLayer>['hitTarget']>>;
type PriceRange={mid:number;spread:number};
type Gesture={id:number;start:Point} & (
  | {kind:'price';scale:number}
  | {kind:'line';position:number}
  | {kind:'pan';from:number;mid:number;step:number;prior?:PriceRange}
  | {kind:'place'}
  | {kind:'edit';target:Target;value:Annotation|null}
);
type Geometry={
  right:number;bottom:number;latest:number;edge:number;unit:number;view:View;range:Range;position:number;
  x:(index:number)=>number;y:(price:number)=>number;price:(y:number)=>number;
  colors:Record<DrawingColor,string>;controls:DrawingControls;
};
type Mouse=MouseEvent<HTMLCanvasElement>;
type Pointer=PointerEvent<HTMLCanvasElement>;
function coords(e:Mouse){
  const box=e.currentTarget.getBoundingClientRect();
  return {x:e.clientX-box.left,y:e.clientY-box.top};
}

export function createInteraction(repaint:()=>void,actions:()=>{pan:(from:number)=>void;seek:(index:number)=>void;pause:()=>void}){
  let g:Geometry;
  let drag:Gesture|null=null,cursor:Point|null=null;
  let scale=1;
  let manual:PriceRange|undefined;
  let checkFit=false;
  let cross:Point|null=null;
  const editing=new Set<string>();
  const layer=createDrawingLayer(
    p=>({x:g.x((p.time-g.range.start)/g.range.step+.5),y:g.y(+p.price)}),
    price=>g.y(+price),()=>Math.min(g.right,g.edge),()=>g.colors);
  function timeAt(x:number){
    const i=Math.floor((x-g.x(0))/g.unit);
    const time=g.range.start+i*g.range.step;
    return time<0||i>=Math.floor(g.position)?null:time;
  }
  function priceAt(y:number){
    const value=g.price(y);
    if(!Number.isFinite(value)||value<=0)return null;
    const text=value.toFixed(18).replace(/\.?0+$/,'');
    return +text>0?text:null;
  }
  function pointAt(p:Point):Coordinate|null{
    const time=timeAt(p.x),price=priceAt(p.y);
    return time===null||price===null?null:{time,price};
  }
  function onLine(p:Point){
    if(g.edge>g.right)return false;
    const label=p.y>=g.bottom&&Math.abs(p.x-clamp(g.edge,31,g.right-30))<=29;
    return label||Math.abs(p.x-g.edge)<=6;
  }
  function inside(p:Point){
    return p.x>=0&&p.x<=Math.min(g.edge,g.right)&&p.y>=0&&p.y<g.bottom&&Number.isFinite(g.price(p.y));
  }
  function hover(node:HTMLCanvasElement,p:Point){
    const line=onLine(p);
    cross=p.x>=0&&p.x<g.right&&p.y>=0&&p.y<g.bottom?p:null;
    cursor=!line&&inside(p)?p:null;
    const hit=layer.pointer(g.controls.draft,cursor);
    node.style.cursor=line?'ew-resize':p.x>=g.right?'ns-resize':g.controls.draft&&cursor?'crosshair':
      hit?(hit.part==='body'?'grab':'move'):cross?'none':'grab';
    return hit;
  }
  function down(e:Pointer){
    if(e.button!==0||drag)return;
    const start=coords(e),base={id:e.pointerId,start};
    const target=hover(e.currentTarget,start);
    if(onLine(start))drag={...base,kind:'line',position:Math.floor(g.position)};
    else if(start.x>=g.right)drag={...base,kind:'price',scale};
    else if(g.controls.onPoint&&inside(start))drag={...base,kind:'place'};
    else if(target&&!editing.has(target.drawing.id))drag={...base,kind:'edit',target,value:null};
    else drag={...base,kind:'pan',from:g.view.from,mid:g.price(g.bottom*.4),
      step:(g.price(0)-g.price(g.bottom*.8))/(g.bottom*.8),prior:manual};
    if(drag.kind!=='price')actions().pause();
    repaint();
    if(drag.kind==='pan'||drag.kind==='edit')e.currentTarget.style.cursor='grabbing';
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e:Pointer){
    const p=coords(e);
    if(!drag){hover(e.currentTarget,p);repaint();return}
    if(e.pointerId!==drag.id)return;
    const dx=p.x-drag.start.x,dy=p.y-drag.start.y;
    switch(drag.kind){
      case 'price':
        scale=clamp(drag.scale*Math.exp(-dy*.013),.025,16);repaint();break;
      case 'pan':
        // Freeze the price projection at grab time so neither auto-fit nor a page load moves the anchor.
        if(Number.isFinite(drag.mid)){
          manual={mid:drag.mid+dy*drag.step,spread:drag.step*g.bottom*.8*scale};
        }
        actions().pan(drag.from-dx/g.unit);break;
      case 'line':
        actions().seek(clamp(Math.round(drag.position+dx/g.unit),Math.ceil(g.view.from),Math.min(g.latest,Math.floor(g.view.from+g.view.span))));break;
      case 'place':
        cursor=inside(p)?p:null;repaint();break;
      case 'edit':{
        drag.value=Math.hypot(dx,dy)<3?null:translateDrawing(drag.target,dx,dy,timeAt,priceAt);
        layer.preview(drag.target.drawing,drag.value);repaint();break;
      }
    }
  }
  function finish(e:Pointer){
    if(!drag||drag.id!==e.pointerId)return;
    const commit=e.type==='pointerup',p=coords(e);
    const action=drag;drag=null;
    if(action.kind==='pan'&&(!commit||Math.abs(p.y-action.start.y)<Math.max(4,Math.abs(p.x-action.start.x)*.08))){
      manual=action.prior;
      checkFit=true;
    }
    if(action.kind==='line')checkFit=true;
    if(action.kind==='edit'){
      const drawing=action.target.drawing;
      const clear=()=>{editing.delete(drawing.id);layer.preview(drawing,null);repaint()};
      if(commit&&action.value&&g.controls.onEdit){
        editing.add(drawing.id);
        void g.controls.onEdit(drawing,action.value).then(clear,clear);
      }else clear();
    }
    if(commit&&action.kind==='place'&&inside(p)&&Math.hypot(p.x-action.start.x,p.y-action.start.y)<6){
      const point=pointAt(p);
      if(point)g.controls.onPoint?.(point);
    }
    hover(e.currentTarget,p);repaint();
  }
  return {
    get geometry(){return g},
    get cross(){return drag?null:cross},
    ruler(point:Point|null){cross=point;cursor=null},
    get scale(){return scale},
    get manual(){return manual},
    fitIfClipped(min:number,max:number,position:number,span:number){
      if(!manual){checkFit=false;return}
      if(drag||!Number.isFinite(min))return;
      if(!checkFit&&g?.position===position&&g.view.span===span)return;
      checkFit=false;
      const half=manual.spread/(2*scale);
      if(max>manual.mid+half||min<manual.mid-half){
        manual=undefined;scale=Math.min(1,scale);
      }
    },
    get busy(){return !!drag},
    rescale(factor:number){scale=clamp(scale*factor,.025,16);repaint()},
    paint(ctx:CanvasRenderingContext2D,next:Geometry){
      g=next;
      const cutoff=g.range.start+Math.floor(g.position)*g.range.step;
      // Do not show a trend or rectangle that relies on a still-hidden anchor.
      const visible=g.controls.drawings?.filter(({value:v})=>v.kind!=='level'&&v.from.time<cutoff&&(v.kind==='ray'||v.to.time<cutoff));
      layer.update(visible??[]);
      layer.pointer(g.controls.draft,cursor&&inside(cursor)?cursor:null);
      if(Number.isFinite(g.price(0)))layer.paintCanvas(ctx,{width:g.right,height:g.bottom});
    },
    handlers:{
      onPointerDown:down,onPointerMove:move,onPointerUp:finish,onPointerCancel:finish,onLostPointerCapture:finish,
      onPointerLeave(){if(!drag){cursor=null;cross=null;repaint()}},
      onContextMenu(e:Mouse){
        const p=coords(e);
        const drawing=inside(p)&&!onLine(p)&&layer.hit(p.x,p.y);
        if(drawing){
          e.preventDefault();
          if(!drag&&!editing.has(drawing.id))g.controls.onRemove?.(drawing);
        }
      },
      onDoubleClick(e:Mouse){if(coords(e).x>=g.right){scale=1;manual=undefined;repaint()}}
    }
  };
}

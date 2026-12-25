import {densityLayer} from '../density/layer.ts';
import {useDensityLines} from '../density/feed.tsx';
import {chartPreferences} from './Layouts.tsx';
import {wheelZoom} from './wheel-zoom.ts';
import {useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {FormationContext,formationFrame} from '../formations/formation-overlay.ts';
import type {ReactNode} from 'react';
import {LineStyle,CandlestickSeries,HistogramSeries,LineSeries,ColorType,CrosshairMode,TickMarkType,createChart,createSeriesMarkers} from 'lightweight-charts';
import {recordChartFrame} from './chart-timing.ts';
import type {IChartApi,IPriceLine,ISeriesApi,ISeriesMarkersPluginApi,Logical,Time,UTCTimestamp} from 'lightweight-charts';
import type {PriceAlert} from '../../../../../packages/contracts/src/price-alerts.ts';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {frameBucket,frameMs} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {ChartOiPoint,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {Annotation,Coordinate,Drawing,DrawingDraft} from './annotations.ts';
import {candleColors,chartPalettes,useTheme} from '../../theme.tsx';
import {createDrawingLayer,translateDrawing} from './drawing-layer.ts';
import {chartPanels,chartPriceFormat,chartSignalMarkers,chartTimeSlots} from './chart-data.ts';
import {bindChartCrosshair} from './crosshair.ts';
import {bindPriceRuler,rangeTurnover,rulerLabelPosition} from './price-ruler.ts';
import type {PriceMeasurement} from './price-ruler.ts';
import {syncOiPane} from './oi-pane-size.ts';

const seconds=(ms:number)=>Math.floor(ms/1000) as UTCTimestamp;
const pricing=(bar:Bar)=>({time:seconds(bar.openAt),open:+bar.open,high:+bar.high,low:+bar.low,close:+bar.close});
const volume=(bar:Bar,palette:typeof chartPalettes[keyof typeof chartPalettes])=>({time:seconds(bar.openAt),value:+bar.turnover,
  color:+bar.close>=+bar.open?palette.volumeUp:palette.volumeDown});
const timeFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
const dateFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short'});
const detailTimeFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
type ChartHandles={
  api:IChartApi;candles:ISeriesApi<'Candlestick'>;volume:ISeriesApi<'Histogram'>;marks:ISeriesMarkersPluginApi<Time>;
  densities:ReturnType<typeof densityLayer>;
  drawingLayer:ReturnType<typeof createDrawingLayer>;
  refreshDrawingPointer:()=>void;
  cancelZoom:()=>void;
  rebaseZoom:ReturnType<typeof wheelZoom>['rebase'];
  pendingFit?:number;
  oi?:ISeriesApi<'Line'>;
};
const emptyDrawings:Drawing[]=[];
const emptyOi:ChartOiPoint[]=[];
type DrawingDrag={id:number;x:number;y:number;target:NonNullable<ReturnType<ChartHandles['drawingLayer']['hitTarget']>>;value:Annotation|null};
export type SharedChartZoom={id:string;listeners:Map<string,(span:number)=>void>;span?:number;onChange:(span:number)=>void};
export type MarketChartProps={instrument?:string;onExpand?:()=>void;watermark?:string;bars:Bar[];signals:Signal[];expanded?:boolean;oi?:ChartOiPoint[];drawings?:Drawing[];draft?:DrawingDraft;
  priceAlerts?:PriceAlert[];onRemovePriceAlert?:(alert:PriceAlert)=>void;
  onEditPriceAlert?:(alert:PriceAlert,price:string)=>Promise<void>;sharedZoom?:SharedChartZoom;
  openedAt?:number;historyUnavailable?:boolean;historyRefreshing?:boolean;visibilityRef?:React.Ref<HTMLDivElement>;
  tickSize?:string;frame?:ChartFrame;eventAt?:number;windowBars?:number;windowRevision?:number;fitInitialWindow?:boolean;
  onEarlier?:()=>void;onZoomOut?:()=>void;onPoint?:(p:Coordinate)=>void;onRemove?:(drawing:Drawing)=>void;
  onEdit?:(drawing:Drawing,value:Annotation)=>Promise<void>;tools?:ReactNode};

export function MarketChart({instrument,onExpand,watermark,bars,signals,expanded=false,oi=emptyOi,sharedZoom,drawings=emptyDrawings,draft,openedAt,
  priceAlerts,onRemovePriceAlert,onEditPriceAlert,historyUnavailable,historyRefreshing,visibilityRef,tickSize,frame='3m',eventAt,windowBars=60,windowRevision=0,fitInitialWindow=false,onPoint,onRemove,onEdit,onEarlier,onZoomOut,tools}:MarketChartProps) {
  const {levels,focus}=useDensityLines(eventAt===undefined?instrument:undefined);
  const [measurement,setMeasurement]=useState<PriceMeasurement|null>(null);
  const {theme}=useTheme();
  const palette=chartPalettes[theme];
  const colors=useRef(palette);
  colors.current=palette;
  const host=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(openedAt===undefined||document.hidden)return;
    let task=requestAnimationFrame(()=>{
      task=requestAnimationFrame(()=>{if(!document.hidden&&host.current?.clientWidth)recordChartFrame(openedAt);});
    });
    return ()=>cancelAnimationFrame(task);
  },[openedAt]);
  const eventGuide=useRef<HTMLDivElement>(null);
  const handles=useRef<ChartHandles|null>(null);
  const view=useContext(FormationContext);
  const formation=view&&frame===formationFrame(view.item)?view.item:undefined;
  const trend=formation&&'direction' in formation?formation:undefined;
  const line=formation&&'line' in formation?formation.line:undefined;
  const previous=useRef<Bar[]>([]);
  const axis=useRef<number[]>([]);
  const expandCard=useRef(onExpand);
  expandCard.current=onExpand;
  const action=useRef(onPoint);
  const pendingDraft=useRef(draft);
  const remove=useRef(onRemove);
  const levelLines=useRef(new Map<string,IPriceLine>());
  const levelPreview=useRef(new Map<string,string>());
  const levelActions=useRef({alerts:priceAlerts,remove:onRemovePriceAlert,edit:onEditPriceAlert});
  levelActions.current={alerts:priceAlerts,remove:onRemovePriceAlert,edit:onEditPriceAlert};
  const edit=useRef(onEdit);
  const cutoff=useRef(eventAt);
  const earlier=useRef(onEarlier);
  const zoomOut=useRef(onZoomOut);
  const viewportRevision=useRef(-1);
  const manualViewport=useRef(false);
  const format=useRef<{tickSize:string|undefined;price:ReturnType<typeof chartPriceFormat>}|undefined>(undefined);
  const panelData=useRef<{bars:Bar[];oi:ChartOiPoint[]}|undefined>(undefined);
  const zoom=useRef(sharedZoom);
  zoom.current=sharedZoom;
  action.current=onPoint;
  pendingDraft.current=draft;
  remove.current=onRemove;
  edit.current=onEdit;
  cutoff.current=eventAt;
  earlier.current=onEarlier;
  zoomOut.current=onZoomOut;
  useEffect(()=>{
    if(!host.current) return;
    const surface=host.current;
    const trackViewport=expanded||fitInitialWindow;
    const palette=colors.current;
    const api=createChart(surface,{
      autoSize:true,layout:{background:{type:ColorType.Solid,color:palette.background},textColor:palette.text,fontFamily:'system-ui',fontSize:10,attributionLogo:false},
      grid:{vertLines:{color:palette.grid},horzLines:{color:palette.grid}},
      handleScale:{mouseWheel:false},
      crosshair:{mode:CrosshairMode.Normal,vertLine:{visible:false},horzLine:{visible:false}},
      timeScale:{borderColor:palette.border,timeVisible:true,secondsVisible:false,rightOffset:4,shiftVisibleRangeOnNewBar:!expanded,
        lockVisibleTimeRangeOnResize:fitInitialWindow,minBarSpacing:formation?0.25:0.5,
        tickMarkFormatter:(time:Time,type:TickMarkType)=>typeof time==='number'
          ?((expanded||frame!=='3m')&&type<=TickMarkType.DayOfMonth?dateFormat:timeFormat).format(time*1000):''},
      localization:{timeFormatter:(time:Time)=>typeof time==='number'?(expanded?detailTimeFormat:timeFormat).format(time*1000):''},
      rightPriceScale:{borderColor:palette.border,scaleMargins:{top:.10,bottom:.30}},
    });
    const candles=api.addSeries(CandlestickSeries,candleColors(theme));
    const volumes=api.addSeries(HistogramSeries,{priceScaleId:'volume',lastValueVisible:false,priceLineVisible:false,priceFormat:{type:'volume'}});
    volumes.priceScale().applyOptions({scaleMargins:{top:.79,bottom:0}});
    const marks=createSeriesMarkers(candles,[]);
    const scale=api.timeScale();
    const step=frameMs(frame);
    const axisSize=()=>axis.current.length;
    const axisTime=(index:number)=>axis.current[index];
    function timeAt(x:number) {
      const origin=scale.logicalToCoordinate(0 as Logical),second=scale.logicalToCoordinate(1 as Logical);
      if(!previous.current.length||origin===null||second===null||origin===second) return null;
      const logical=(x-origin)/(second-origin);
      const index=Math.min(Math.max(0,Math.floor(logical)),axisSize()-1);
      const before=axisTime(index);
      const next=logical>=0&&index+1<axisSize()?axisTime(index+1):undefined;
      return Math.round(before+(logical-index)*(next===undefined?step:next-before));
    }
    const xAt=(time:number)=>{
      if(!previous.current.length) return null;
      const size=axisSize();
      let low=0,high=size;
      while(low<high) {
        const mid=(low+high)>>>1;
        if(axisTime(mid)<=time) low=mid+1;
        else high=mid;
      }
      const index=Math.max(0,low-1);
      const before=axisTime(index),next=low>0&&low<size?axisTime(low):undefined;
      const startX=scale.logicalToCoordinate(index as Logical),endX=scale.logicalToCoordinate((index+1) as Logical);
      if(startX===null||endX===null) return null;
      return startX+(endX-startX)*(time-before)/(next===undefined?step:next-before);
    };
    const priceY=(price:string)=>candles.priceToCoordinate(Number(price));
    const layer=createDrawingLayer(point=>{
      const x=xAt(point.time),y=priceY(point.price);
      return x===null||y===null?null:{x,y};
    },priceY,()=>cutoff.current===undefined?scale.width():scale.timeToCoordinate(seconds(frameBucket(cutoff.current,frame)))??scale.width(),()=>colors.current.drawings);
    const densities=densityLayer(xAt,p=>candles.priceToCoordinate(p),()=>colors.current,p=>candles.priceFormatter().format(p));
    candles.attachPrimitive(densities.primitive);
    candles.attachPrimitive(layer.primitive);
    let cursor:{x:number;y:number}|null=null;
    let drag:DrawingDrag|null=null;
    let levelDrag:{id:number;alert:PriceAlert;y:number;priceY:number;price:string|null}|null=null;
    let hoveredLevel:string|undefined;
    const editingLevels=new Set<string>();
    let disposed=false;
    const editing=new Set<string>();
    function hitLevel(point:{x:number;y:number}|null) {
      let closest:PriceAlert|undefined,distance=7;
      if(point)for(const alert of levelActions.current.alerts??[]) {
        const y=candles.priceToCoordinate(Number(alert.price));
        if(y!==null&&Math.abs(y-point.y)<distance){closest=alert;distance=Math.abs(y-point.y);}
      }
      return closest;
    }
    const refreshDrawingPointer=()=>{
      const target=layer.pointer(pendingDraft.current,cursor);
      const level=!action.current&&levelActions.current.edit?levelDrag?.alert??hitLevel(cursor):undefined;
      const next=level?.id;
      if(hoveredLevel!==next) {
        const old=levelActions.current.alerts?.find(alert=>alert.id===hoveredLevel);
        if(old)levelLines.current.get(old.id)?.applyOptions({color:old.enabled?colors.current.levels.active:colors.current.levels.inactive,lineWidth:1});
        hoveredLevel=next;
      }
      if(level)levelLines.current.get(level.id)?.applyOptions({color:level.enabled?colors.current.levels.hover:colors.current.levels.inactiveHover,lineWidth:2});
      if(drag||levelDrag) surface.dataset.drawingCursor='grabbing';
      else if(level&&!editingLevels.has(level.id))surface.dataset.drawingCursor='grab';
      else if(edit.current&&target&&!editing.has(target.drawing.id)) {
        surface.dataset.drawingCursor=target.part==='body'?'grab':'move';
      } else delete surface.dataset.drawingCursor;
    };
    const smooth=wheelZoom(api,surface,()=>chartPreferences().smoothness,span=>zoom.current?.onChange(span));
    const chart:ChartHandles={densities,cancelZoom:smooth.cancel,rebaseZoom:smooth.rebase,api,candles,volume:volumes,marks,drawingLayer:layer,refreshDrawingPointer};
    let detachOiPane:(()=>void)|undefined;
    if(expanded) {
      chart.oi=api.addSeries(LineSeries,{color:palette.oi,lineWidth:1,priceLineVisible:false,crosshairMarkerVisible:false,
        priceFormat:{type:'volume'}},1);
      const [main,openInterest]=api.panes();
      if(main&&openInterest) detachOiPane=syncOiPane(surface,main,openInterest);
    }
    function plotPoint(event:MouseEvent) {
      const pane=candles.getPane().getHTMLElement()?.getBoundingClientRect();
      if(!pane) return null;
      const x=event.clientX-pane.left-api.priceScale('left',0).width(),y=event.clientY-pane.top;
      return x>=0&&x<=scale.width()&&y>=0&&y<pane.height?{x,y}:null;
    }
    let pressed:{x:number;y:number}|null=null;
    let panStart:number|null=null;
    let axisPointer:number|undefined;
    let pendingZoom:number|undefined;
    const touches=new Set<number>();
    function drawingTime(x:number) {
      const time=timeAt(x);
      return time===null||time<0||cutoff.current!==undefined&&time>cutoff.current?null:time;
    }
    function drawingPrice(y:number) {
      const price=candles.coordinateToPrice(y);
      if(price===null||!Number.isFinite(price)||price<=0) return null;
      const decimals=Math.min(24,Math.max(12,format.current?.price.precision??0));
      const text=price.toFixed(decimals).replace(/\.?0+$/,'');
      return Number(text)>0?text:null;
    }
    function moveDrawing(event:PointerEvent) {
      if(!drag) return;
      const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
      const gap=drag.target.drawing.value.kind==='level'?Math.abs(dy):Math.hypot(dx,dy);
      if(!drag.value&&gap<3) return;
      const value=translateDrawing(drag.target,dx,dy,drawingTime,drawingPrice);
      if(!value) return;
      drag.value=gap===0?null:value;
      layer.preview(drag.target.drawing,drag.value);
    }
    function finishDrawing(save=false) {
      if(!drag) return;
      const {id,target:{drawing},value}=drag;
      drag=null;
      if(surface.hasPointerCapture(id)) surface.releasePointerCapture(id);
      const commit=edit.current;
      if(save&&value&&commit) {
        editing.add(drawing.id);
        const clear=()=>{
          if(disposed) return;
          editing.delete(drawing.id);
          layer.preview(drawing,null);
          refreshDrawingPointer();
        };
        void commit(drawing,value).then(clear,clear);
      } else layer.preview(drawing,null);
      refreshDrawingPointer();
    }
    function moveLevel(event:PointerEvent) {
      if(!levelDrag)return;
      const dy=event.clientY-levelDrag.y;
      if(!levelDrag.price&&Math.abs(dy)<3)return;
      const price=drawingPrice(levelDrag.priceY+dy);
      if(price===null)return;
      levelDrag.price=price;
      levelPreview.current.set(levelDrag.alert.id,price);
      levelLines.current.get(levelDrag.alert.id)?.applyOptions({price:Number(price)});
    }
    function finishLevel(save=false) {
      if(!levelDrag)return;
      const {id,alert,price}=levelDrag;levelDrag=null;
      if(surface.hasPointerCapture(id))surface.releasePointerCapture(id);
      const clear=(saved=false)=>{
        editingLevels.delete(alert.id);
        levelPreview.current.delete(alert.id);
        const current=levelActions.current.alerts?.find(item=>item.id===alert.id);
        // A newer server revision may already include an edit from another chart/window.
        if(current)levelLines.current.get(alert.id)?.applyOptions({price:Number(saved&&price&&current.version<=alert.version?price:current.price)});
        if(disposed)return;
        refreshDrawingPointer();
      };
      if(save&&price&&Number(price)!==Number(alert.price)&&levelActions.current.edit){
        editingLevels.add(alert.id);
        void levelActions.current.edit(alert,price).then(()=>clear(true),()=>clear());
      }else clear();
    }
    function reportZoomAfterInput() {
      if(!zoom.current||pendingZoom!==undefined) return;
      const before=scale.getVisibleLogicalRange();
      if(!before) return;
      pendingZoom=requestAnimationFrame(()=>{
        pendingZoom=undefined;
        const range=scale.getVisibleLogicalRange();
        if(!range) return;
        const span=range.to-range.from;
        if(Math.abs(span-(before.to-before.from))>.01) zoom.current?.onChange(span);
      });
    }
    const onPointerDown=(event:PointerEvent)=>{
      smooth.cancel();
      const point=event.button===0?plotPoint(event):null;
      pressed=action.current?point:null;
      const level=!action.current&&levelActions.current.edit?hitLevel(point):undefined;
      if(level&&!drag&&!levelDrag&&!editingLevels.has(level.id)){
        const priceY=candles.priceToCoordinate(Number(level.price));
        if(priceY!==null){
          event.preventDefault();event.stopPropagation();pressed=null;panStart=null;
          levelDrag={id:event.pointerId,alert:level,y:event.clientY,priceY,price:null};
          surface.setPointerCapture(event.pointerId);refreshDrawingPointer();return;
        }
      }
      const target=!action.current&&edit.current&&point&&layer.hitTarget(point.x,point.y);
      if(target&&!drag&&!editing.has(target.drawing.id)) {
        event.preventDefault();
        event.stopPropagation();
        panStart=null;
        drag={id:event.pointerId,x:event.clientX,y:event.clientY,target,value:null};
        surface.setPointerCapture(event.pointerId);
        refreshDrawingPointer();
        return;
      }
      panStart=trackViewport&&event.button===0?event.clientX:null;
      if(!zoom.current) return;
      if(event.pointerType==='touch') touches.add(event.pointerId);
      const pane=candles.getPane().getHTMLElement()?.getBoundingClientRect();
      if(event.button===0&&pane&&event.clientY>=pane.bottom) axisPointer=event.pointerId;
    };
    const onClick=(event:MouseEvent)=>{
      const point=plotPoint(event),start=pressed;
      pressed=null;
      if(!action.current||!point||!start||Math.hypot(point.x-start.x,point.y-start.y)>5) return;
      const time=drawingTime(point.x),price=drawingPrice(point.y);
      if(time!==null&&price!==null) action.current({time,price});
    };
    const onDoubleClick=(event:MouseEvent)=>{
      if(!expandCard.current||event.button!==0||action.current||surface.dataset.measuring)return;
      const point=plotPoint(event);
      if(point&&!hitLevel(point)&&!layer.hitTarget(point.x,point.y))expandCard.current();
    };
    const onContextMenu=(event:MouseEvent)=>{
      const point=plotPoint(event);
      if(point&&levelActions.current.remove) {
        const closest=hitLevel(point);
        if(closest) {
          event.preventDefault();
          if(!drag&&!levelDrag&&!editingLevels.has(closest.id))levelActions.current.remove(closest);
          return;
        }
      }
      const drawing=point&&layer.hit(point.x,point.y);
      if(drawing&&remove.current) {
        event.preventDefault();
        if(!drag&&!editing.has(drawing.id)) remove.current(drawing);
      }
    };
    surface.addEventListener('pointerdown',onPointerDown,true);
    const onPointerMove=(event:PointerEvent)=>{
      if(levelDrag?.id===event.pointerId){
        event.stopPropagation();cursor=plotPoint(event);moveLevel(event);return;
      }
      if(drag?.id===event.pointerId) {
        event.stopPropagation();
        cursor=plotPoint(event);
        moveDrawing(event);
        return;
      }
      if(axisPointer===event.pointerId||touches.size>1) reportZoomAfterInput();
      if(panStart!==null&&(event.buttons&1)&&Math.abs(event.clientX-panStart)>3) manualViewport.current=true;
      cursor=plotPoint(event);refreshDrawingPointer();
    };
    const onPointerEnd=(event:PointerEvent)=>{
      if(levelDrag?.id===event.pointerId){
        event.stopPropagation();if(event.type==='pointerup')moveLevel(event);
        finishLevel(event.type==='pointerup');return;
      }
      if(drag?.id===event.pointerId) {
        event.stopPropagation();
        if(event.type==='pointerup') moveDrawing(event);
        finishDrawing(event.type==='pointerup');
      }
      touches.delete(event.pointerId);
      if(axisPointer===event.pointerId) axisPointer=undefined;
    };
    const onPointerLeave=(event:PointerEvent)=>{
      if(drag?.id===event.pointerId||levelDrag?.id===event.pointerId) return;
      onPointerEnd(event);cursor=null;refreshDrawingPointer();
    };
    const onTouchStart=(event:TouchEvent)=>{
      if(!drag&&!levelDrag) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onBlur=()=>{finishDrawing();finishLevel();};
    const onEscape=(event:KeyboardEvent)=>{if(event.key==='Escape'&&levelDrag){event.preventDefault();finishLevel();}};
    surface.addEventListener('pointermove',onPointerMove,true);
    for(const type of ['pointerup','pointercancel','lostpointercapture'] as const) surface.addEventListener(type,onPointerEnd,true);
    surface.addEventListener('pointerleave',onPointerLeave);
    surface.addEventListener('touchstart',onTouchStart,{passive:false,capture:true});
    surface.addEventListener('click',onClick);
    surface.addEventListener('dblclick',onDoubleClick);
    surface.addEventListener('contextmenu',onContextMenu);
    window.addEventListener('blur',onBlur);
    window.addEventListener('keydown',onEscape);
    let historyTimer:ReturnType<typeof setTimeout>|undefined;
    api.timeScale().subscribeVisibleLogicalRangeChange(range=>{
      clearTimeout(historyTimer);
      if(earlier.current&&range&&range.from<=12&&previous.current.length&&(!trackViewport||manualViewport.current)) {
        historyTimer=setTimeout(()=>{
          if((scale.getVisibleLogicalRange()?.from??Infinity)<=12)earlier.current?.();
        },120);
      }
    });
    const onWheel=(event:WheelEvent)=>{
      if(drag||levelDrag) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if(trackViewport&&(event.deltaX||event.deltaY)) manualViewport.current=true;
      if(!event.deltaY||Math.abs(event.deltaX)>Math.abs(event.deltaY)){
        smooth.cancel();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if(surface.dataset.measuring)return;
      smooth.wheel(event);
      if(event.deltaY>0&&previous.current.length) zoomOut.current?.();
    };
    surface.addEventListener('wheel',onWheel,{passive:false,capture:true});
    const detachRuler=bindPriceRuler(surface,()=>{
      const pane=candles.getPane().getHTMLElement()?.getBoundingClientRect();
      if(!pane) return null;
      return {top:pane.top,left:pane.left+api.priceScale('left',0).width(),width:api.timeScale().width(),height:pane.height};
    },y=>candles.coordinateToPrice(y),price=>candles.priceToCoordinate(price),timeAt,xAt,(fromX,toX)=>{
      const start=scale.coordinateToLogical(fromX),end=scale.coordinateToLogical(toX);
      if(start===null||end===null) return null;
      const first=Math.max(0,Math.min(start,end)),last=Math.min(axisSize()-1,Math.max(start,end));
      const observed=new Set(previous.current.map(bar=>bar.openAt));
      if(axis.current.slice(first,last+1).some(at=>!observed.has(at))) return null;
      return first<=last?rangeTurnover(previous.current,axisTime(first),axisTime(last)):null;
    },setMeasurement,step,()=>format.current?.price.precision??2);
    const detachCrosshair=bindChartCrosshair(surface,api,candles,volumes,()=>Number(previous.current.at(-1)?.close),timeAt,xAt);
    const snapshot=(event:Event)=>(event as CustomEvent).detail(api.takeScreenshot());
    surface.addEventListener('kontur-snapshot',snapshot);
    handles.current=chart;
    return ()=>{
      clearTimeout(historyTimer);
      smooth.cancel();
      if(pendingZoom!==undefined) cancelAnimationFrame(pendingZoom);
      surface.removeEventListener('wheel',onWheel,true);
      surface.removeEventListener('pointerdown',onPointerDown,true);
      surface.removeEventListener('pointermove',onPointerMove,true);
      for(const type of ['pointerup','pointercancel','lostpointercapture'] as const) surface.removeEventListener(type,onPointerEnd,true);
      surface.removeEventListener('pointerleave',onPointerLeave);
      surface.removeEventListener('touchstart',onTouchStart,true);
      surface.removeEventListener('click',onClick);
      surface.removeEventListener('dblclick',onDoubleClick);
      surface.removeEventListener('contextmenu',onContextMenu);
      window.removeEventListener('blur',onBlur);
      window.removeEventListener('keydown',onEscape);
      finishDrawing();
      finishLevel();
      disposed=true;
      delete surface.dataset.drawingCursor;
      detachRuler();
      surface.removeEventListener('kontur-snapshot',snapshot);
      detachCrosshair();
      detachOiPane?.();
      if(chart.pendingFit!==undefined)cancelAnimationFrame(chart.pendingFit);
      previous.current=[];axis.current=[];format.current=undefined;panelData.current=undefined;viewportRevision.current=-1;
      manualViewport.current=false;handles.current=null;api.remove();
    };
  },[expanded,frame,fitInitialWindow]);
  useEffect(()=>{
    const h=handles.current;
    if(!h) return;
    h.api.applyOptions({layout:{background:{type:ColorType.Solid,color:palette.background},textColor:palette.text},
      grid:{vertLines:{color:palette.grid},horzLines:{color:palette.grid}},
      timeScale:{borderColor:palette.border},rightPriceScale:{borderColor:palette.border}});
    h.candles.applyOptions(candleColors(theme));
    h.oi?.applyOptions({color:palette.oi});
    const range=h.api.timeScale().getVisibleLogicalRange();
    h.volume.setData(previous.current.map(bar=>volume(bar,palette)));
    if(range) h.api.timeScale().setVisibleLogicalRange(range);
  },[palette,expanded,frame,fitInitialWindow]);
  useEffect(()=>{
    const h=handles.current;
    if(!h) return;
    const old=previous.current;
    const oldAxis=axis.current;
    const times=chartTimeSlots(bars,frame,windowBars);
    if(eventAt!==undefined&&bars.length&&times.at(-1)!==frameBucket(eventAt,frame)) times.push(frameBucket(eventAt,frame));
    const hasGaps=times.length!==bars.length;
    const timelineChanged=times.length!==oldAxis.length||times.some((at,i)=>at!==oldAxis[i]);
    const mostRecent=bars.at(-1);
    const scale=h.api.timeScale();
    const expandedRange=expanded?scale.getVisibleLogicalRange():null;
    const stablePrefix=bars.length>=old.length && bars[old.length-1]?.openAt===old.at(-1)?.openAt &&
      bars.slice(0,Math.max(0,old.length-1)).every((bar,i)=>bar===old[i]);
    const priorFormat=format.current;
    const incremental=stablePrefix&&priorFormat?.tickSize===tickSize;
    let price=chartPriceFormat(incremental?bars.slice(Math.max(0,old.length-1)):bars,tickSize);
    if(incremental&&priorFormat&&priorFormat.price.precision>price.precision) price=priorFormat.price;
    if(!priorFormat||priorFormat.price.precision!==price.precision||priorFormat.price.minMove!==price.minMove) {
      h.candles.applyOptions({priceFormat:price});
    }
    format.current={tickSize,price};
    const initialWindow=fitInitialWindow?Math.min(windowBars,Math.max(20,bars.length)):windowBars;
    const grewIntoWindow=fitInitialWindow&&!manualViewport.current&&!zoom.current?.span&&
      initialWindow>Math.max(20,old.length);
    // The stream and archive may arrive before the first chart frame. During
    // that frame getVisibleLogicalRange() still reports the library default.
    const pendingFit=h.pendingFit!==undefined&&!manualViewport.current;
    const initial=bars.length>0&&(!old.length||viewportRevision.current!==windowRevision||grewIntoWindow||pendingFit);
    if(bars!==old&&eventAt===undefined&&old.length&&mostRecent&&stablePrefix&&!hasGaps&&oldAxis.length===old.length) {
      for(const bar of bars.slice(old.length-1)) {h.candles.update(pricing(bar));h.volume.update(volume(bar,palette));}
    } else if(bars!==old||timelineChanged) {
      const viewport=expanded?null:scale.getVisibleRange();
      const range=expanded?null:scale.getVisibleLogicalRange();
      const shift=!expanded&&old.length?times.indexOf(oldAxis[0]):0;
      const byTime=new Map(bars.map(bar=>[bar.openAt,bar]));
      h.candles.setData(times.map(at=>byTime.has(at)?pricing(byTime.get(at)!):{time:seconds(at)}));
      h.volume.setData(times.map(at=>byTime.has(at)?volume(byTime.get(at)!,palette):{time:seconds(at)}));
      // Filling earlier missing slots changes logical indices even when the
      // latest candle has not changed. Keep a live viewport at the right edge.
      const followedLiveEdge=eventAt===undefined&&old.length&&timelineChanged&&range&&range.to>=oldAxis.length-1;
      if(!initial&&range&&followedLiveEdge) {
        const delta=times.length-oldAxis.length;
        if(shift>0)h.rebaseZoom({from:range.from+shift,to:range.to+shift});
        scale.setVisibleLogicalRange({from:(range.from+delta) as Logical,to:(range.to+delta) as Logical});
      } else if(!initial&&range&&!expanded&&shift>=0) {
        // Keep the spacing of the logical slots as the compact chart backfills.
        if(shift)h.rebaseZoom({from:range.from+shift,to:range.to+shift});
        scale.setVisibleLogicalRange({from:(range.from+shift) as Logical,to:(range.to+shift) as Logical});
      } else if(!initial&&viewport&&bars.length) scale.setVisibleRange(viewport);
    }
    if(expanded) {
      const prior=panelData.current;
      const timesChanged=!prior||prior.bars.length!==bars.length||bars.some((bar,i)=>bar.openAt!==prior.bars[i].openAt);
      if(!prior||timesChanged||prior.oi!==oi) h.oi?.setData(chartPanels(bars,oi,[],frame).oi);
      panelData.current={bars,oi};
    }
    previous.current=bars;
    axis.current=times;
    if(initial) viewportRevision.current=windowRevision;
    if(initial&&(!expandedRange||!manualViewport.current)) {
      const from=times.length-initialWindow;
      const firstBar=bars[Math.max(0,bars.length-initialWindow)];
      // Include the selected candles even when gaps add empty slots between them.
      const left=fitInitialWindow?Math.min(from,times.indexOf(firstBar.openAt)):
        expanded?(times.length<30?times.length-30:Math.max(0,from)):from;
      scale.setVisibleLogicalRange({from:left,to:times.length+3});
      if(h.pendingFit!==undefined)cancelAnimationFrame(h.pendingFit);
      h.pendingFit=requestAnimationFrame(()=>{
        h.pendingFit=undefined;
        if(manualViewport.current||!fitInitialWindow)return;
        const range=scale.getVisibleLogicalRange();
        if(!range||Math.abs(range.from-left)>.01||Math.abs(range.to-times.length-3)>.01)
          scale.setVisibleLogicalRange({from:left,to:times.length+3});
      });
    } else if(expandedRange&&old.length&&mostRecent) {
      // Keep fractional zoom and padding while replacing data in the shared time scale.
      const oldIndex=Math.max(0,Math.min(oldAxis.length-1,Math.floor(expandedRange.from)));
      const anchor=oldAxis[oldIndex];
      const newIndex=times.indexOf(anchor);
      const follow=!manualViewport.current&&eventAt===undefined&&expandedRange.to>=oldAxis.length-1&&timelineChanged;
      const shift=follow?times.length-oldAxis.length:newIndex<0?0:newIndex-oldIndex;
      const from=expandedRange.from+shift,to=expandedRange.to+shift;
      if(shift)h.rebaseZoom({from,to});
      const current=scale.getVisibleLogicalRange();
      if(!current||Math.abs(from-current.from)>.001||Math.abs(to-current.to)>.001) scale.setVisibleLogicalRange({from,to});
    }
    const markers=chartSignalMarkers(bars,signals,frame).map(marker=>({
      ...marker,position:'aboveBar' as const,shape:'circle' as const,color:palette.signal,
    }));
    // A confirmed minute can fall inside the still-open 3m display candle.
    const detectedAt=trend?.firstSeen!=null?frameBucket(trend.firstSeen-1,frame):undefined;
    if(trend&&detectedAt!==undefined&&bars.some(b=>b.openAt===detectedAt)){
      const up=trend.direction==='up';
      const detection={time:seconds(detectedAt),position:up?'belowBar' as const:'aboveBar' as const,
        shape:'circle' as const,color:up?palette.up:palette.down,size:1.4};
      h.marks.setMarkers([...markers,detection].sort((a,b)=>a.time-b.time));
    }else h.marks.setMarkers(markers);
  },[bars,signals,expanded,frame,eventAt,tickSize,windowBars,windowRevision,fitInitialWindow,oi,palette,trend]);
  // Use only existing candle times so the overlay cannot shift the time axis.
  const anchor=line?.a;
  const start=anchor?.at,slope=line?.slope,base=anchor?.price;
  const end=bars.at(-1)?.openAt;
  const canDraw=start!==undefined&&bars.some(b=>b.openAt===start);
  useEffect(()=>{
    const h=handles.current;
    if(!h||!canDraw||start===undefined||base===undefined||slope===undefined||end===undefined||end<=start)return;
    const color=palette===chartPalettes.dark?'#edf3fc':'#324566';
    const series=h.api.addSeries(LineSeries,{color,lineWidth:2,lastValueVisible:false,priceLineVisible:false,
      crosshairMarkerVisible:false,autoscaleInfoProvider:()=>null});
    series.setData([{time:seconds(start),value:base},{time:seconds(end),value:base+slope*((end-start)/60000)}]);
    return ()=>{if(handles.current===h)h.api.removeSeries(series);};
  },[canDraw,start,end,slope,base,expanded,frame,fitInitialWindow,palette]);
  useEffect(()=>{
    const h=handles.current;
    if(!h||!sharedZoom)return;
    const {id,listeners,span}=sharedZoom;
    const scale=h.api.timeScale();
    const update=(next:number)=>{
      h.cancelZoom();
      const range=scale.getVisibleLogicalRange();
      if(!range||Math.abs(next-(range.to-range.from))<.001)return;
      manualViewport.current=true;
      scale.setVisibleLogicalRange({from:(range.to-next) as Logical,to:range.to});
    };
    listeners.set(id,update);
    if(span)update(span);
    return ()=>{listeners.delete(id);};
  },[sharedZoom?.listeners,sharedZoom?.id,frame,expanded,fitInitialWindow]);
  useEffect(()=>{
    const h=handles.current;
    const line=eventGuide.current;
    if(!h||!line||eventAt===undefined||!bars.length) return;
    const scale=h.api.timeScale();
    const time=seconds(frameBucket(eventAt,frame));
    const update=()=>{
      const x=scale.timeToCoordinate(time);
      const pane=h.candles.getPane().getHTMLElement();
      line.hidden=x===null||!pane||x<0||x>=scale.width();
      if(!line.hidden&&pane&&x!==null) {
        line.style.left=(x+h.api.priceScale('left',0).width())+'px';
        line.style.height=pane.getBoundingClientRect().height+'px';
      }
    };
    const observer=new ResizeObserver(update);
    if(host.current) observer.observe(host.current);
    scale.subscribeVisibleLogicalRangeChange(update);
    update();
    return ()=>{observer.disconnect();scale.unsubscribeVisibleLogicalRangeChange(update);};
  },[bars,frame,eventAt,expanded]);
  useEffect(()=>{
    const h=handles.current;
    if(!h) return;
    h.drawingLayer.update(drawings);
    const lines:IPriceLine[]=[];
    for(const {value} of drawings) {
      if(value.kind==='level') lines.push(h.candles.createPriceLine({price:+value.price,color:palette.drawings[value.color??'white'],
        lineVisible:false,axisLabelVisible:true}));
    }
    return ()=>{
      if(handles.current!==h) return;
      for(const line of lines) h.candles.removePriceLine(line);
    };
  },[drawings,expanded,frame,eventAt,palette]);
  useEffect(()=>{
    const h=handles.current;
    if(!h)return;
    const lines=new Map((priceAlerts??[]).map(alert=>[alert.id,h.candles.createPriceLine({price:Number(levelPreview.current.get(alert.id)??alert.price),color:alert.enabled?palette.levels.active:palette.levels.inactive,
      lineStyle:LineStyle.Dashed,lineWidth:1,axisLabelVisible:false,title:''})]));
    levelLines.current=lines;h.refreshDrawingPointer();
    return ()=>{if(handles.current===h)for(const line of lines.values())h.candles.removePriceLine(line);if(levelLines.current===lines)levelLines.current=new Map();};
  },[priceAlerts,expanded,frame,fitInitialWindow,palette]);
  useEffect(()=>{handles.current?.refreshDrawingPointer();},[draft,expanded,frame]);
  useEffect(()=>{handles.current?.densities.update(levels,focus);},[levels,focus,expanded,frame,fitInitialWindow]);
  return <div ref={visibilityRef} className={'chart'+(expanded?' expanded':'')} aria-label="Свечи и оборот, МСК" data-drawing-chart={tools?true:undefined}>
    <div className="chart-surface" ref={host} data-density-count={levels.length||undefined} data-formation={canDraw||trend?formation?.id:undefined} data-measuring={measurement?true:undefined}/>
    {watermark&&<span className="chart-watermark" aria-hidden="true">{watermark}</span>}
    {(historyUnavailable||historyRefreshing)&&<span className="chart-history-warning" role="status" style={{position:'absolute',bottom:3,left:38,zIndex:2,pointerEvents:'none',fontSize:10,color:'var(--muted)'}}>
      {historyUnavailable?'История временно недоступна':'Обновляю историю…'}
    </span>}
    {eventAt!==undefined&&<div ref={eventGuide} className="chart-event-guide" hidden aria-label="Момент сигнала"/>}
    {measurement&&<RulerOverlay measurement={measurement}/>}
    {tools}
  </div>;
}

export function RulerOverlay({measurement}:{measurement:PriceMeasurement}) {
  const {from,to,direction,label,elapsed,turnover,change,count}=measurement;
  const output=useRef<HTMLOutputElement>(null);
  useLayoutEffect(()=>{
    const node=output.current!;
    const {left,top}=rulerLabelPosition(measurement,node.offsetWidth,node.offsetHeight);
    node.style.left=left+'px';
    node.style.top=top+'px';
  },[measurement]);
  const x=to.x-from.x;
  const y=to.y-from.y;
  return <div className={'chart-ruler '+direction}>
    <span className="chart-ruler-area" style={{left:Math.min(from.x,to.x),top:Math.min(from.y,to.y),width:Math.abs(x),height:Math.abs(y)}}/>
    <svg className="ruler-guides" width="100%" height="100%" stroke="currentColor" fill="none">
      <path d={`M${from.x} ${from.y+y/2}h${x}m${-5*Math.sign(x)} -4l${5*Math.sign(x)} 4l${-5*Math.sign(x)} 4`}/>
      <path d={`M${from.x+x/2} ${from.y}v${y}m-4 ${-5*Math.sign(y)}l4 ${5*Math.sign(y)}l4 ${-5*Math.sign(y)}`}/>
    </svg>
    <output ref={output} data-testid="price-ruler" aria-live="off" aria-label={`${change}, ${label}, ${count} св., ${elapsed}, ${turnover==='—'?'Оборот недоступен':`Оборот ${turnover} USDT`}`}><b>{change} ({label})</b><div>{count} св. · <span>{elapsed}</span></div><div>Объём <span>{turnover}</span> USDT</div></output>
  </div>;
}

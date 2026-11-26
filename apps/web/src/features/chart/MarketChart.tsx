import {useEffect,useRef,useState} from 'react';
import {CandlestickSeries,HistogramSeries,LineSeries,ColorType,CrosshairMode,TickMarkType,createChart,createSeriesMarkers} from 'lightweight-charts';
import type {IChartApi,IPriceLine,ISeriesApi,ISeriesMarkersPluginApi,Logical,MouseEventParams,Time,UTCTimestamp} from 'lightweight-charts';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {frameBucket} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {LiqPoint,OiPoint,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {Coordinate,Drawing} from './annotations.ts';
import {chartPanels,chartPriceFormat} from './chart-data.ts';
import {bindChartCrosshair} from './crosshair.ts';
import {bindPriceRuler} from './price-ruler.ts';
import type {PriceMeasurement} from './price-ruler.ts';

const seconds=(ms:number)=>Math.floor(ms/1000) as UTCTimestamp;
const pricing=(bar:Bar)=>({time:seconds(bar.openAt),open:+bar.open,high:+bar.high,low:+bar.low,close:+bar.close});
const volume=(bar:Bar)=>({time:seconds(bar.openAt),value:+bar.turnover,color:+bar.close>=+bar.open?'#176657':'#793944'});
const timeFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
const dateFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short'});
const detailTimeFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
type ChartHandles={
  api:IChartApi;candles:ISeriesApi<'Candlestick'>;volume:ISeriesApi<'Histogram'>;marks:ISeriesMarkersPluginApi<Time>;
  oi?:ISeriesApi<'Line'>;long?:ISeriesApi<'Histogram'>;short?:ISeriesApi<'Histogram'>;
};
const emptyDrawings:Drawing[]=[];
const emptyOi:OiPoint[]=[];
const emptyLiq:LiqPoint[]=[];
type Props={bars:Bar[];signals:Signal[];expanded?:boolean;oi?:OiPoint[];liq?:LiqPoint[];drawings?:Drawing[];
  focus?:number;tickSize?:string;frame?:ChartFrame;eventAt?:number;windowBars?:number;windowRevision?:number;
  onEarlier?:()=>void;onZoomOut?:()=>void;onPoint?:(p:Coordinate)=>void};

export function MarketChart({bars,signals,expanded=false,oi=emptyOi,liq=emptyLiq,drawings=emptyDrawings,focus=0,
  tickSize,frame='3m',eventAt,windowBars=60,windowRevision=0,onPoint,onEarlier,onZoomOut}:Props) {
  const [measurement,setMeasurement]=useState<PriceMeasurement|null>(null);
  const host=useRef<HTMLDivElement>(null);
  const eventGuide=useRef<HTMLDivElement>(null);
  const handles=useRef<ChartHandles|null>(null);
  const previous=useRef<Bar[]>([]);
  const action=useRef(onPoint);
  const earlier=useRef(onEarlier);
  const zoomOut=useRef(onZoomOut);
  const viewportRevision=useRef(-1);
  const format=useRef<{tickSize:string|undefined;price:ReturnType<typeof chartPriceFormat>}|undefined>(undefined);
  const panelData=useRef<{bars:Bar[];oi:OiPoint[];liq:LiqPoint[]}|undefined>(undefined);
  action.current=onPoint;
  earlier.current=onEarlier;
  zoomOut.current=onZoomOut;
  useEffect(()=>{
    if(!host.current) return;
    const surface=host.current;
    const api=createChart(surface,{
      autoSize:true,layout:{background:{type:ColorType.Solid,color:'#131920'},textColor:'#8796a5',fontFamily:'system-ui',fontSize:10,attributionLogo:true},
      grid:{vertLines:{color:'#1d2732'},horzLines:{color:'#1d2732'}},
      crosshair:{mode:CrosshairMode.Normal,vertLine:{visible:false},horzLine:{visible:false}},
      timeScale:{borderColor:'#293542',timeVisible:true,secondsVisible:false,rightOffset:4,
        tickMarkFormatter:(time:Time,type:TickMarkType)=>typeof time==='number'
          ?((expanded||frame!=='3m')&&type<=TickMarkType.DayOfMonth?dateFormat:timeFormat).format(time*1000):''},
      localization:{timeFormatter:(time:Time)=>typeof time==='number'?(expanded?detailTimeFormat:timeFormat).format(time*1000):''},
      rightPriceScale:{borderColor:'#293542',scaleMargins:{top:.10,bottom:.30}},
    });
    const candles=api.addSeries(CandlestickSeries,{upColor:'#41d5a7',downColor:'#f06e78',borderVisible:false,wickUpColor:'#41d5a7',wickDownColor:'#f06e78'});
    const volumes=api.addSeries(HistogramSeries,{priceScaleId:'volume',lastValueVisible:false,priceLineVisible:false,priceFormat:{type:'volume'}});
    volumes.priceScale().applyOptions({scaleMargins:{top:.79,bottom:0}});
    const marks=createSeriesMarkers(candles,[]);
    const chart:ChartHandles={api,candles,volume:volumes,marks};
    if(expanded) {
      chart.oi=api.addSeries(LineSeries,{color:'#c49df6',lineWidth:1,priceLineVisible:false,crosshairMarkerVisible:false,priceFormat:{type:'volume'}},1);
      chart.long=api.addSeries(HistogramSeries,{color:'#ef9279',priceLineVisible:false,priceFormat:{type:'volume'}},2);
      chart.short=api.addSeries(HistogramSeries,{color:'#6bb1f4',priceLineVisible:false,priceFormat:{type:'volume'}},2);
      const [main,openInterest,liquidations]=api.panes();
      main?.setStretchFactor(4);
      openInterest?.setStretchFactor(1.3);
      liquidations?.setStretchFactor(1.3);
    }
    const point=(event:MouseEventParams<Time>)=>{
      if(typeof event.time!=='number'||!event.point||event.paneIndex!==0) return;
      const price=candles.coordinateToPrice(event.point.y);
      if(price===null||price<=0) return;
      action.current?.({time:event.time*1000,price:price.toFixed(12).replace(/\.?0+$/,'')});
    };
    api.subscribeClick(point);
    let historyTimer:ReturnType<typeof setTimeout>|undefined;
    api.timeScale().subscribeVisibleLogicalRangeChange(range=>{
      clearTimeout(historyTimer);
      if(earlier.current&&range&&range.from<=12&&previous.current.length) historyTimer=setTimeout(()=>earlier.current?.(),120);
    });
    const onWheel=(event:WheelEvent)=>{
      if(event.deltaY>0&&previous.current.length) zoomOut.current?.();
    };
    surface.addEventListener('wheel',onWheel,{passive:true});
    const detachRuler=bindPriceRuler(surface,()=>{
      const pane=candles.getPane().getHTMLElement()?.getBoundingClientRect();
      if(!pane) return null;
      return {top:pane.top,left:pane.left+api.priceScale('left',0).width(),width:api.timeScale().width(),height:pane.height};
    },y=>candles.coordinateToPrice(y),price=>candles.priceToCoordinate(price),setMeasurement);
    const detachCrosshair=bindChartCrosshair(surface,api);
    handles.current=chart;
    return ()=>{
      clearTimeout(historyTimer);
      surface.removeEventListener('wheel',onWheel);
      detachRuler();
      detachCrosshair();
      previous.current=[];format.current=undefined;panelData.current=undefined;viewportRevision.current=-1;handles.current=null;api.remove();
    };
  },[expanded,frame]);
  useEffect(()=>{
    const h=handles.current;
    if(!h) return;
    const old=previous.current;
    const mostRecent=bars.at(-1);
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
    const initial=bars.length>0&&(!old.length||viewportRevision.current!==windowRevision);
    if(eventAt===undefined&&old.length && mostRecent && stablePrefix) {
      for(const bar of bars.slice(old.length-1)) {h.candles.update(pricing(bar));h.volume.update(volume(bar));}
    } else {
      const viewport=h.api.timeScale().getVisibleRange();
      const range=h.api.timeScale().getVisibleLogicalRange();
      const shift=!expanded&&old.length?bars.findIndex(bar=>bar.openAt===old[0].openAt):0;
      const data=bars.map(pricing);
      h.candles.setData(eventAt!==undefined&&bars.length
        ? [...data,{time:seconds(frameBucket(eventAt,frame))}]:data);
      h.volume.setData(bars.map(volume));
      if(!initial&&range&&shift>0) {
        // Keep the zoomed-out slots in view as earlier bars fill them.
        h.api.timeScale().setVisibleLogicalRange({from:(range.from+shift) as Logical,to:(range.to+shift) as Logical});
      } else if(!initial&&viewport&&bars.length) h.api.timeScale().setVisibleRange(viewport);
    }
    previous.current=bars;
    if(initial) {
      viewportRevision.current=windowRevision;
      h.api.timeScale().setVisibleLogicalRange({from:Math.max(0,bars.length-windowBars),to:bars.length+3});
    }
    const active=new Set(bars.map(b=>b.openAt));
    h.marks.setMarkers([...new Map(signals.map(s=>[s.id,s])).values()].filter(s=>active.has(frameBucket(s.marketAt,frame))).map(s=>({
      time:seconds(frameBucket(s.marketAt,frame)),position:'aboveBar' as const,shape:'circle' as const,color:'#ffd281',id:s.id,
    })).sort((a,b)=>a.time-b.time));
  },[bars,signals,expanded,frame,eventAt,tickSize,windowBars,windowRevision]);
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
    if(!h||!expanded) return;
    const prior=panelData.current;
    if(prior?.oi===oi&&prior.liq===liq&&prior.bars.length===bars.length&&bars.every((bar,i)=>bar.openAt===prior.bars[i].openAt)) return;
    const data=chartPanels(bars,oi,liq,frame);
    h.oi?.setData(data.oi);
    h.long?.setData(data.long);
    h.short?.setData(data.short);
    panelData.current={bars,oi,liq};
  },[expanded,bars,oi,liq,frame]);
  useEffect(()=>{
    const h=handles.current;
    if(!h) return;
    const lines:IPriceLine[]=[];
    const trends:ISeriesApi<'Line'>[]=[];
    for(const {value} of drawings) {
      if(value.kind==='level') lines.push(h.candles.createPriceLine({price:+value.price,color:'#f5c477',lineWidth:1,axisLabelVisible:true}));
      else {
        const [first,last]=[value.from,value.to].sort((a,b)=>a.time-b.time);
        if(eventAt!==undefined&&first.time>eventAt) continue;
        const end=eventAt!==undefined&&last.time>eventAt
          ?{time:eventAt,price:String(Number(first.price)+(Number(last.price)-Number(first.price))*(eventAt-first.time)/(last.time-first.time))}
          :last;
        const series=h.api.addSeries(LineSeries,{color:'#f5c477',lineWidth:1,priceLineVisible:false,lastValueVisible:false,
          crosshairMarkerVisible:false,autoscaleInfoProvider:()=>null,priceFormat:format.current?.price});
        const sameCandle=frameBucket(first.time,frame)===frameBucket(end.time,frame);
        const points=[first,end].map(p=>({time:seconds(sameCandle&&eventAt===undefined?p.time:frameBucket(p.time,frame)),value:+p.price}));
        if(points[0].time!==points[1].time) series.setData(points);
        trends.push(series);
      }
    }
    return ()=>{
      if(handles.current!==h) return;
      for(const line of lines) h.candles.removePriceLine(line);
      for(const trend of trends) h.api.removeSeries(trend);
    };
  },[drawings,expanded,frame,eventAt]);
  useEffect(()=>{if(focus) handles.current?.api.timeScale().scrollToRealTime();},[focus]);
  return <div className={'chart'+(expanded?' expanded':'')} aria-label="Свечи и оборот, МСК">
    <div className="chart-surface" ref={host}/>
    {eventAt!==undefined&&<div ref={eventGuide} className="chart-event-guide" hidden aria-label="Момент сигнала"/>}
    {measurement&&<RulerOverlay measurement={measurement}/>}
  </div>;
}

function RulerOverlay({measurement}:{measurement:PriceMeasurement}) {
  const {from,to,direction,label,labelLeft,labelTop}=measurement;
  const x=to.x-from.x;
  const y=to.y-from.y;
  return <div className={'chart-ruler '+direction}>
    <span className="chart-ruler-line" style={{left:from.x,top:from.y,width:Math.hypot(x,y),transform:'rotate('+Math.atan2(y,x)+'rad)'}}/>
    <span className="chart-ruler-point" style={{left:from.x,top:from.y}}/>
    <span className="chart-ruler-point" style={{left:to.x,top:to.y}}/>
    <output data-testid="price-ruler" aria-live="off" style={{left:labelLeft,top:labelTop}}>{label}</output>
  </div>;
}

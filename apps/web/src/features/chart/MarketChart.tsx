import {useEffect,useRef} from 'react';
import {CandlestickSeries,HistogramSeries,LineSeries,ColorType,createChart,createSeriesMarkers} from 'lightweight-charts';
import type {IChartApi,IPriceLine,ISeriesApi,ISeriesMarkersPluginApi,MouseEventParams,Time,UTCTimestamp} from 'lightweight-charts';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {bucket} from '../../../../../packages/contracts/src/time.ts';
import type {LiqPoint,OiPoint,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {Coordinate,Drawing} from './annotations.ts';

const seconds=(ms:number)=>Math.floor(ms/1000) as UTCTimestamp;
const pricing=(bar:Bar)=>({time:seconds(bar.openAt),open:+bar.open,high:+bar.high,low:+bar.low,close:+bar.close});
const volume=(bar:Bar)=>({time:seconds(bar.openAt),value:+bar.turnover,color:+bar.close>=+bar.open?'#176657':'#793944'});
const timeFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
type ChartHandles={
  api:IChartApi;candles:ISeriesApi<'Candlestick'>;volume:ISeriesApi<'Histogram'>;marks:ISeriesMarkersPluginApi<Time>;
  oi?:ISeriesApi<'Line'>;long?:ISeriesApi<'Histogram'>;short?:ISeriesApi<'Histogram'>;
};
const emptyDrawings:Drawing[]=[];
const emptyOi:OiPoint[]=[];
const emptyLiq:LiqPoint[]=[];
type Props={bars:Bar[];signals:Signal[];expanded?:boolean;oi?:OiPoint[];liq?:LiqPoint[];drawings?:Drawing[];focus?:number;onPoint?:(p:Coordinate)=>void};

export function MarketChart({bars,signals,expanded=false,oi=emptyOi,liq=emptyLiq,drawings=emptyDrawings,focus=0,onPoint}:Props) {
  const host=useRef<HTMLDivElement>(null);
  const handles=useRef<ChartHandles|null>(null);
  const previous=useRef<Bar[]>([]);
  const action=useRef(onPoint);
  action.current=onPoint;
  useEffect(()=>{
    if(!host.current) return;
    const api=createChart(host.current,{
      autoSize:true,layout:{background:{type:ColorType.Solid,color:'#131920'},textColor:'#8796a5',fontFamily:'system-ui',fontSize:10,attributionLogo:true},
      grid:{vertLines:{color:'#1d2732'},horzLines:{color:'#1d2732'}},
      timeScale:{borderColor:'#293542',timeVisible:true,secondsVisible:false,rightOffset:4,tickMarkFormatter:(time:Time)=>typeof time==='number'?timeFormat.format(time*1000):''},
      localization:{timeFormatter:(time:Time)=>typeof time==='number'?timeFormat.format(time*1000):''},
      rightPriceScale:{borderColor:'#293542',scaleMargins:{top:.10,bottom:.30}},
    });
    const candles=api.addSeries(CandlestickSeries,{upColor:'#41d5a7',downColor:'#f06e78',borderVisible:false,wickUpColor:'#41d5a7',wickDownColor:'#f06e78'});
    const volumes=api.addSeries(HistogramSeries,{priceScaleId:'volume',lastValueVisible:false,priceLineVisible:false,priceFormat:{type:'volume'}});
    volumes.priceScale().applyOptions({scaleMargins:{top:.79,bottom:0}});
    const marks=createSeriesMarkers(candles,[]);
    const chart:ChartHandles={api,candles,volume:volumes,marks};
    if(expanded) {
      chart.oi=api.addSeries(LineSeries,{color:'#c49df6',lineWidth:1,priceLineVisible:false,priceFormat:{type:'volume'}},1);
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
    handles.current=chart;
    return ()=>{previous.current=[];handles.current=null;api.remove();};
  },[expanded]);
  useEffect(()=>{
    const h=handles.current;
    if(!h) return;
    const old=previous.current;
    const mostRecent=bars.at(-1);
    const stablePrefix=bars.length>=old.length && bars[old.length-1]?.openAt===old.at(-1)?.openAt &&
      bars.slice(0,Math.max(0,old.length-1)).every((bar,i)=>bar===old[i]);
    if(old.length && mostRecent && stablePrefix) {
      for(const bar of bars.slice(old.length-1)) {h.candles.update(pricing(bar));h.volume.update(volume(bar));}
    } else {
      const viewport=h.api.timeScale().getVisibleRange();
      h.candles.setData(bars.map(pricing));
      h.volume.setData(bars.map(volume));
      if(!old.length && bars.length) h.api.timeScale().setVisibleLogicalRange({from:Math.max(0,bars.length-60),to:bars.length+3});
      else if(viewport&&bars.length) h.api.timeScale().setVisibleRange(viewport);
    }
    previous.current=bars;
    const active=new Set(bars.map(b=>b.openAt));
    h.marks.setMarkers([...new Map(signals.map(s=>[s.id,s])).values()].filter(s=>active.has(bucket(s.marketAt))).map(s=>({
      time:seconds(bucket(s.marketAt)),position:'aboveBar' as const,shape:'circle' as const,color:'#ffd281',id:s.id,
    })).sort((a,b)=>a.time-b.time));
  },[bars,signals,expanded]);
  useEffect(()=>{
    const h=handles.current;
    if(!h||!expanded) return;
    const oiData=[...new Map(oi.map(p=>[seconds(p.time),+p.base])).entries()].sort((a,b)=>a[0]-b[0]);
    const liqData=[...new Map(liq.map(p=>[seconds(p.time),p])).entries()].sort((a,b)=>a[0]-b[0]);
    h.oi?.setData(oiData.map(([time,value])=>({time,value})));
    h.long?.setData(liqData.map(([time,p])=>({time,value:+p.long})));
    h.short?.setData(liqData.map(([time,p])=>({time,value:-Number(p.short)})));
  },[expanded,oi,liq]);
  useEffect(()=>{
    const h=handles.current;
    if(!h) return;
    const lines:IPriceLine[]=[];
    const trends:ISeriesApi<'Line'>[]=[];
    for(const {value} of drawings) {
      if(value.kind==='level') lines.push(h.candles.createPriceLine({price:+value.price,color:'#f5c477',lineWidth:1,axisLabelVisible:true}));
      else {
        const series=h.api.addSeries(LineSeries,{color:'#f5c477',lineWidth:1,priceLineVisible:false,lastValueVisible:false,
          crosshairMarkerVisible:false,autoscaleInfoProvider:()=>null});
        const points=[value.from,value.to].sort((a,b)=>a.time-b.time).map(p=>({time:seconds(p.time),value:+p.price}));
        if(points[0].time!==points[1].time) series.setData(points);
        trends.push(series);
      }
    }
    return ()=>{
      if(handles.current!==h) return;
      for(const line of lines) h.candles.removePriceLine(line);
      for(const trend of trends) h.api.removeSeries(trend);
    };
  },[drawings,expanded]);
  useEffect(()=>{if(focus) handles.current?.api.timeScale().scrollToRealTime();},[focus]);
  return <div className={'chart'+(expanded?' expanded':'')} ref={host} aria-label="Свечи и оборот, МСК"/>;
}

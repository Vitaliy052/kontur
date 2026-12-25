import {createChart,CandlestickSeries,HistogramSeries,ColorType,type UTCTimestamp} from 'lightweight-charts';
import type {View} from './selection.ts';

const zone=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
const stamp=(t:number)=>zone.format(t);
const seconds=(ms:number)=>ms/1000 as UTCTimestamp;
function plot(v:View){
  const card=document.createElement('article');
  const end=new Date(v.asOf+3*3600000);
  const date=end.toISOString().slice(5,10).split('-').reverse().join('.');
  card.innerHTML='<header><b></b><strong></strong><span></span><time></time></header><main></main>';
  document.body.append(card);
  card.querySelector('b')!.textContent=v.label;
  card.querySelector('strong')!.textContent=v.symbol;
  card.querySelector('span')!.textContent=v.stage==='formed'?'Сформирована':'Третий подход';
  card.querySelector('time')!.textContent=date+'   '+stamp(v.asOf)+' МСК   ·   1м';
  const node=card.querySelector('main')!;
  const chart=createChart(node,{
    width:node.clientWidth,height:node.clientHeight,
    layout:{background:{type:ColorType.Solid,color:'#0c1118'},textColor:'#92a1b3',fontSize:12,fontFamily:'Segoe UI'},
    grid:{vertLines:{color:'#19232f'},horzLines:{color:'#19232f'}},
    rightPriceScale:{borderVisible:false,scaleMargins:{top:0.065,bottom:0.225}},
    timeScale:{timeVisible:true,secondsVisible:false,borderColor:'#23303d',minBarSpacing:0.5,
      tickMarkFormatter:(t:number)=>stamp(t*1000)},
    handleScroll:false,handleScale:false,
  });
  const decimals=Math.max(...v.bars.flatMap(b=>[b.low,b.high].map(x=>(String(+x).split('.')[1]??'').length)));
  const candles=chart.addSeries(CandlestickSeries,{priceFormat:{type:'price',precision:decimals,minMove:10**-decimals},
    upColor:'#22c6ac',downColor:'#ef6378',wickUpColor:'#36cdb5',wickDownColor:'#ef7486',borderVisible:false,
    priceLineVisible:false,lastValueVisible:false});
  candles.setData(v.bars.map(b=>({time:seconds(b.openAt),open:+b.open,high:+b.high,low:+b.low,close:+b.close})));
  const vol=chart.addSeries(HistogramSeries,{priceScaleId:'vol',priceLineVisible:false,lastValueVisible:false});
  vol.priceScale().applyOptions({scaleMargins:{top:0.868,bottom:0}});
  vol.setData(v.bars.map(b=>({time:seconds(b.openAt),value:+b.turnover,color:+b.close>=+b.open?'#17524f':'#663341'})));
  chart.timeScale().setVisibleLogicalRange({from:-1,to:v.bars.length+Math.max(4,v.bars.length*0.055)});
  return ()=>{
    const overlay=document.createElement('canvas');
    const scale=window.devicePixelRatio;
    overlay.width=node.clientWidth*scale;overlay.height=node.clientHeight*scale;
    node.append(overlay);
    const ctx=overlay.getContext('2d')!;
    ctx.scale(scale,scale);
    const x=(t:number)=>Number(chart.timeScale().timeToCoordinate(seconds(t)));
    const y=(price:number)=>Number(candles.priceToCoordinate(price));
    const n=(v.asOf-v.first)/60000-1;
    const dx=(x(v.asOf-60000)-x(v.first))/n;
    ctx.beginPath();
    ctx.moveTo(x(v.first),y(v.price));
    ctx.lineTo(x(v.asOf-60000)+dx*2,y(v.price+(n+2)*v.slope));
    ctx.strokeStyle='#f4f7ff';ctx.lineWidth=1.65;ctx.stroke();
    for(const m of v.markers){
      ctx.beginPath();ctx.arc(x(m.time),y(m.price),3.3,0,Math.PI*2);
      ctx.fillStyle='#0c1118';ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=1.5;ctx.stroke();
    }
  };
}
Object.assign(window,{drawViews:async(views:View[])=>{
  const draw=views.map(plot);
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  draw.forEach(f=>f());
}});

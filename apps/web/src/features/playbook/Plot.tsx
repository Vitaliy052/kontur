import {useLayoutEffect,useRef,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {chartPalettes,useTheme} from '../../theme.tsx';
import type {DrawingControls} from '../chart/DrawingTools.tsx';
import {RulerOverlay} from '../chart/MarketChart.tsx';
import {bindPriceRuler,type PriceMeasurement} from '../chart/price-ruler.ts';
import {createInteraction} from './interaction.ts';
import {clockFor,clamp,dateLabel,type Range,type View} from './timeline.ts';

type Props={
  controls:DrawingControls;pan:(from:number)=>void;pause:()=>void;
  barAt:(i:number)=>Bar|undefined;oldest:number;latest:number;range:Range;view:View;position:number;
  precision:number;format:(price:number)=>string;zoom:(scale:number,anchor:number)=>void;seek:(index:number)=>void;
};
const day=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short'});
const margin=17;
const axis=(width:number)=>width<550?78:100;

export function Plot(props:Props){
  const {position,range}=props;
  const clock=clockFor(range.step);
  const [measurement,setMeasurement]=useState<PriceMeasurement|null>(null);
  const timeTag=useRef<HTMLSpanElement>(null);
  const priceTag=useRef<HTMLSpanElement>(null);
  const canvas=useRef<HTMLCanvasElement>(null);
  const {theme}=useTheme();
  const palette=chartPalettes[theme];
  const current=useRef(props);
  const repaint=useRef(()=>{});
  const [pointer]=useState(()=>createInteraction(()=>repaint.current(),()=>current.current));
  useLayoutEffect(()=>{
    current.current=props;
    repaint.current();
  });
  useLayoutEffect(()=>{
    const node=canvas.current!,ctx=node.getContext('2d')!;
    let width=0,height=0;
    function fraction(x:number){
      return clamp((x-node.getBoundingClientRect().left-margin)/(width-margin-axis(width)),0,1);
    }
    function wheel(event:WheelEvent){
      event.preventDefault();
      if(pointer.busy||node.dataset.measuring)return;
      const f=fraction(event.clientX);
      const delta=clamp(event.deltaY*(event.deltaMode?20:1),-180,180);
      if(f===1){
        pointer.rescale(Math.exp(-delta*.0035));
      }else current.current.zoom(Math.exp(delta*.002),f);
    }
    function resize(){
      width=node.clientWidth;height=node.clientHeight;
      const ratio=window.devicePixelRatio||1;
      node.width=Math.round(width*ratio);node.height=Math.round(height*ratio);
      ctx.setTransform(ratio,0,0,ratio,0,0);
      repaint.current();
    }
    repaint.current=()=>{
      if(width<130||height<100)return;
      const {barAt,view,range,position,format,controls,latest}=current.current;
      const right=width-axis(width),bottom=height-34,unit=(right-margin)/view.span;
      const x=(index:number)=>margin+(index-view.from)*unit;
      // In second replay never paint a close, high or low ahead of its cutoff.
      const seconds=range.step<60000;
      const edge=x(position),first=Math.floor(view.from),end=Math.min(seconds?Math.floor(position):Math.ceil(position),Math.ceil(view.from+view.span));
      const progress=seconds||edge>right?0:position-Math.floor(position);
      const line=(x1:number,y1:number,x2:number,y2:number,color:string)=>{
        ctx.strokeStyle=color;ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
      };
      ctx.fillStyle=palette.background;ctx.fillRect(0,0,width,height);
      ctx.font='12px "Segoe UI", sans-serif';ctx.textBaseline='middle';ctx.textAlign='center';
      const gap=[1,2,3,5,10,15,20,30,40,60,80,120,240].find(n=>unit*n>=79)??240;
      for(let i=Math.ceil(view.from/gap)*gap;i<view.from+view.span;i+=gap){
        const xx=x(i),at=range.start+i*range.step;
        line(xx,0,xx,bottom,palette.grid);
        if(Math.abs(xx-edge)>58){
          ctx.fillStyle=palette.text;
          ctx.fillText(range.step*gap>=86400000?day.format(at):clock.format(at),clamp(xx,28,right-27),bottom+16);
        }
      }
      line(right,0,right,bottom,palette.border);line(0,bottom,width,bottom,palette.border);
      // Bounds only use revealed bars. Blend a new extreme into the scale as its candle appears.
      let min=Infinity,max=-Infinity,volume=0;
      for(let i=first;i<end;i++){
        const b=barAt(i);if(!b)continue;
        const part=i===end-1&&progress&&Number.isFinite(min)?progress:1;
        min=part===1?Math.min(min,+b.low):min+Math.min(0,+b.low-min)*part;
        max=part===1?Math.max(max,+b.high):max+Math.max(0,+b.high-max)*part;
        volume+=Math.max(0,+b.turnover-volume)*part;
      }
      pointer.fitIfClipped(min,max,position,view.span);
      const ph=bottom*.8,mid=pointer.manual?.mid??(min+max)/2;
      const spread=(pointer.manual?.spread??Math.max(max-min,mid*.0001,1e-14)*1.19)/pointer.scale;
      const y=(price:number)=>ph*(.5-(price-mid)/spread);
      const price=(yy:number)=>mid+(.5-yy/ph)*spread;
      if(Number.isFinite(min)){
        const last=edge<=right?barAt(Math.floor(position)-1):undefined;
        const py=last?y(+last.close):-100;
        const lines=Math.max(3,Math.floor(ph/60));
        for(let i=0;i<lines;i++){
          const yy=(i+.5)*ph/lines;
          line(0,yy,right,yy,palette.grid);
          ctx.fillStyle=palette.text;
          if(Math.abs(yy-py)>20)ctx.fillText(format(mid+(.5-yy/ph)*spread),(width+right)/2,yy,width-right-6);
        }
        ctx.save();ctx.beginPath();ctx.rect(0,0,Math.min(edge,right),bottom);ctx.clip();
        for(let i=first;i<end;i++){
          const b=barAt(i);if(!b)continue;
          ctx.globalAlpha=i===end-1&&progress?progress:1;
          const cx=x(i+.5),bw=Math.max(1,unit*.7),up=+b.close>=+b.open;
          const color=up?palette.up:palette.down;
          const top=clamp(y(+b.high),0,ph),low=clamp(y(+b.low),0,ph);
          if(low>0&&top<ph){
            line(cx,top,cx,low,color);
            const open=clamp(y(+b.open),0,ph),close=clamp(y(+b.close),0,ph);
            ctx.fillStyle=color;
            ctx.fillRect(cx-bw/2,Math.min(open,close),bw,Math.max(1,Math.abs(open-close)));
          }
          ctx.fillStyle=up?palette.volumeUp:palette.volumeDown;
          if(volume>0)ctx.fillRect(cx-bw/2,bottom,bw,-bottom*.15*Math.min(1,+b.turnover/volume));
        }
        ctx.restore();
        if(last&&py>=11&&py<ph){
          const color=+last.close>=+last.open?palette.up:palette.down;
          ctx.setLineDash([3,4]);line(0,py,edge,py,color);ctx.setLineDash([]);
          ctx.fillStyle=color;ctx.fillRect(right,py-11,width-right,22);
          ctx.fillStyle=palette.background;ctx.fillText(format(+last.close),(right+width)/2,py,width-right-6);
        }
      }
      pointer.paint(ctx,{view,range,position,latest,right,bottom,unit,edge,x,y,price,controls,colors:palette.drawings});
      const cross=pointer.cross;
      const halfLabel=seconds?37:29;
      const labelX=clamp(edge,halfLabel+2,right-halfLabel-1);
      const stamp=timeTag.current!,quote=priceTag.current!;
      const show=!!cross&&cross.x<=right&&cross.y<=bottom;
      stamp.hidden=!show;quote.hidden=!show||!Number.isFinite(mid);
      let overlap=false;
      if(cross&&show){
        const {x:cx,y:cy}=cross;
        const interval=Math.floor(view.from+(cx-margin)/unit);
        const time=range.start+interval*range.step;
        const inset=seconds?90:77;
        const tagX=clamp(cx,inset,right-inset);
        stamp.textContent=dateLabel.format(time).replace(' г.','')+'  '+clock.format(time);
        stamp.style.left=tagX+'px';
        overlap=Math.abs(tagX-labelX)<inset+halfLabel+1;
        if(!quote.hidden){
          quote.textContent=format(price(cy));
          quote.style.top=clamp(cy,12,bottom-12)+'px';
          quote.style.width=(width-right)+'px';
        }
        ctx.save();
        ctx.setLineDash([4,4]);
        line(cx,0,cx,bottom,palette.text);line(0,cy,right,cy,palette.text);
        ctx.setLineDash([]);
        line(cx-5,cy,cx+5,cy,palette.drawings.white);
        line(cx,cy-5,cx,cy+5,palette.drawings.white);
        ctx.restore();
      }
      ctx.fillStyle='#fff';ctx.shadowColor='#0009';ctx.shadowBlur=3;
      ctx.fillRect(edge-1,0,2,bottom+1);
      if(overlap){ctx.shadowBlur=0;return}
      ctx.beginPath();ctx.roundRect(labelX-halfLabel,bottom+4,halfLabel*2,24,5);ctx.fill();
      ctx.shadowBlur=0;
      ctx.fillStyle='#10151b';ctx.font='600 12px "Segoe UI", sans-serif';
      ctx.fillText(clock.format(range.start+Math.floor(position)*range.step),labelX,bottom+16);
    };
    const logical=(x:number)=>{
      const {view,unit}=pointer.geometry;
      return view.from+(x-margin)/unit;
    };
    const detachRuler=bindPriceRuler(node,()=>{
      const area=node.getBoundingClientRect(),g=pointer.geometry;
      if(!g||pointer.busy)return null;
      return {left:area.left,top:area.top,width:g.right,height:g.bottom};
    },y=>pointer.geometry.price(y),price=>pointer.geometry.y(price),
      x=>range.start+logical(x)*range.step,
      time=>pointer.geometry.x((time-range.start)/range.step),
      (a,b)=>{
        const first=Math.floor(logical(Math.min(a,b))),last=Math.floor(logical(Math.max(a,b)));
        // A selection may extend into empty space, but must never reveal hidden turnover.
        if(last>=Math.floor(current.current.position))return null;
        let sum=0;
        for(let i=first;i<=last;i++){
          const bar=current.current.barAt(i);
          if(!bar||!Number.isFinite(+bar.turnover))return null;
          sum+=+bar.turnover;
        }
        return sum;
      },next=>{
        if(next&&!node.dataset.measuring)current.current.pause();
        if(next)node.dataset.measuring='true';
        else delete node.dataset.measuring;
        pointer.ruler(next?.to??null);
        setMeasurement(next);
      },range.step,()=>current.current.precision);
    const observer=new ResizeObserver(resize);observer.observe(node);
    node.addEventListener('wheel',wheel,{passive:false});
    resize();
    return ()=>{detachRuler();observer.disconnect();node.removeEventListener('wheel',wheel)};
  },[palette,pointer,range]);
  return <><canvas ref={canvas} className="pb-canvas" role="slider" tabIndex={0} aria-label="Линия воспроизведения" aria-description="Зажмите колёсико мыши и потяните, чтобы измерить движение цены"
    aria-valuemin={props.oldest} aria-valuemax={props.latest} aria-valuenow={Math.floor(position)} data-from={props.view.from}
    aria-valuetext={clock.format(range.start+Math.floor(position)*range.step)}
    {...pointer.handlers}/>
    {measurement&&<RulerOverlay measurement={measurement}/>}
    <span ref={timeTag} hidden className="pb-cross-time" />
    <span ref={priceTag} hidden className="pb-cross-price" />
  </>;
}

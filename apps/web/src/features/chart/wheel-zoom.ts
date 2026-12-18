import type {IChartApi} from 'lightweight-charts';

type WindowRange={from:number;to:number};

// Logical ranges include both end candles. Preserve the fractional candle under the pointer.
export function anchoredRange(range:WindowRange,count:number,ratio:number) {
  const shift=range.to-range.from+1-count;
  return {from:range.from+shift*ratio,to:range.to-shift*(1-ratio)};
}

export function wheelSteps(delta:number,mode:number) {
  const pixels=delta*(mode===1?32:mode===2?120:1);
  return Math.max(-3,Math.min(3,pixels/100));
}

export function wheelZoom(chart:IChartApi,host:HTMLElement,smoothness:()=>number,share:(span:number)=>void){
  const scale=chart.timeScale();
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  let frame:number|undefined;
  let rebased:WindowRange|undefined;
  let destination:WindowRange|undefined;
  function rebase(range:WindowRange){
    // setVisibleLogicalRange is committed on the next chart frame. A pending
    // wheel tick must not overwrite the prepend with pre-pagination indices.
    if(target){
      rebased=range;
      destination=anchoredRange(range,target,ratio);
    }
  }
  let target=0,ratio=0,started=0,deadline=0,duration=0;
  function cancel(){
    if(frame!==undefined)cancelAnimationFrame(frame);
    frame=undefined;
    target=0;
    rebased=undefined;
    destination=undefined;
    delete host.dataset.zooming;
  }
  function tick(now:number){
    frame=undefined;
    const range=rebased??scale.getVisibleLogicalRange();
    rebased=undefined;
    if(!range||!target)return cancel();
    const count=range.to-range.from+1;
    const elapsed=Math.max(1,now-started);
    started=now;
    const remaining=duration?Math.exp(-elapsed*5/duration):0;
    const next=count*Math.pow(target/count,1-remaining);
    const done=now>=deadline||Math.abs(next-target)<target*.001;
    const length=done?target:next;
    scale.setVisibleLogicalRange(done&&destination?destination:anchoredRange(range,length,ratio));
    share(length-1);
    if(done)target=0;
    frame=requestAnimationFrame(tick);
  }
  function wheel(event:WheelEvent){
    const range=scale.getVisibleLogicalRange(),width=scale.width();
    if(!range||width<2)return;
    const left=host.getBoundingClientRect().left+chart.priceScale('left',0).width();
    ratio=Math.max(0,Math.min(1,(event.clientX-left+1)/width));
    const steps=wheelSteps(event.deltaY,event.deltaMode);
    const current=range.to-range.from+1;
    // A reversal should respond immediately, even during a fast spin.
    const base=target&&(target-current)*steps>0?target:current;
    target=Math.max(2,Math.min(width/scale.options().minBarSpacing,base*Math.pow(1.12,steps)));
    destination=anchoredRange(range,target,ratio);
    const amount=reduced.matches?0:smoothness();
    duration=amount?50+amount*2.9:0;
    const now=performance.now();
    deadline=now+duration;
    if(frame===undefined){
      started=now;
      host.dataset.zooming='true';
      frame=requestAnimationFrame(tick);
    }
  }
  return {wheel,cancel,rebase};
}

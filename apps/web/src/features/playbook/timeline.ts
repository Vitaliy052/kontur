import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';

export const batch=480;
export const count=2*batch;
export const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,max));
export const dateLabel=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',year:'numeric'});
export const clock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});

export function windowFor(frame:ChartFrame,at?:number,now=Date.now()){
  const step=frameMs(frame),latest=frameBucket(now,frame);
  const target=at===undefined?latest-43*step:Math.min(latest,frameBucket(at,frame));
  const end=Math.min(latest,target+180*step);
  const start=end-count*step;
  return {start,end,step,position:(target-start)/step};
}

export type Range=ReturnType<typeof windowFor>;

// Keep empty time slots intact. Never fill gaps using another interval or an open candle.
export function closedSlots(bars:Bar[],range:Range,offset=0,length=count){
  const slots=Array<Bar|undefined>(length).fill(undefined);
  for(const bar of bars){
    const i=(bar.openAt-range.start)/range.step-offset;
    if(bar.final&&bar.quality!=='partial'&&Number.isInteger(i)&&i>=0&&i<length)slots[i]=bar;
  }
  return slots;
}
export type View={from:number;span:number};

// count is the maximum visible span, not the end of the archive.
export function latestIndex(range:Range,now=Date.now()){
  return Math.floor((now-range.start)/range.step);
}
export function panTimeline(view:View,from:number,position:number,floor:number,latest:number){
  const inset=Math.min(view.span*.25,Math.max(1,position-view.from));
  const left=clamp(from,floor,Math.max(floor,latest-view.span*.5));
  // On rewind pin to the right edge. When moving forward keep some
  // visible history and avoid jumping if the line was already near the left.
  const right=Math.floor(left+view.span);
  const min=left>view.from?Math.round(left+inset):Math.ceil(left);
  const next=clamp(position,min,right);
  return {view:{from:left,span:view.span},position:clamp(next,floor,latest)};
}
export function zoomView(view:View,span:number,anchor:number,position:number,floor=0,latest=count):View{
  span=clamp(span,24,count);
  const from=view.from+(view.span-span)*anchor;
  return {span,from:clamp(from,Math.max(floor,position-span),Math.min(position,latest-span))};
}
export function initialView(position:number,floor=0,latest=count):View{
  return {from:clamp(position-77,floor,latest-120),span:120};
}
export function follow(view:View,position:number,floor=0,latest=count):View{
  if(position<view.from)return {...view,from:Math.max(floor,position-view.span*.2)};
  if(position>view.from+view.span*.9)return {...view,from:Math.max(floor,Math.min(latest-view.span*.9,position-view.span*.9))};
  return view;
}

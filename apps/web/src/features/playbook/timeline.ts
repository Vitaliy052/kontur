import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {isSeconds,playbookStep,recentWindow,utcDay,type PlaybookFrame} from '../../../../../packages/contracts/src/playbook.ts';

export const batch=480;
export const count=2*batch;
export const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,max));
export const dateLabel=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',year:'numeric'});
export const clock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});

export const secondClock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit',second:'2-digit'});
export const clockFor=(step:number)=>step<60000?secondClock:clock;

// The replay clock points to the right edge of a closed candle. Exactly
// 03:00 MSK therefore belongs to the UTC archive that has just ended.
export function weekTargets(at:number,now=Date.now()){
  const offset=at-utcDay(at-1);
  const end=utcDay(now);
  return Array.from({length:7},(_,i)=>end-(7-i)*86400000+offset);
}
export function windowFor(frame:PlaybookFrame,at?:number,now=Date.now(),short=false){
  const step=playbookStep(frame),latest=Math.floor(now/step)*step;
  const target=at===undefined?latest-43*step:Math.min(latest,Math.floor(at/step)*step);
  // Every second page fits exactly inside one UTC trade file. Keep the
  // cursor on the same instant even when a page ends at midnight.
  const pageSize=short&&isSeconds(frame)?recentWindow/step:batch;
  const end=isSeconds(frame)?Math.ceil(target/(pageSize*step))*pageSize*step:Math.min(latest,target+180*step);
  const start=end-count*step;
  return {start,end,step,position:(target-start)/step,pageSize};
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
  const before=range.step<60000?utcDay(now):now;
  return Math.floor((before-range.start)/range.step);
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

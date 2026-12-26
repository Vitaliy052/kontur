import type {DensityConfig} from '../../../../../packages/contracts/src/density.ts';
import type {Bar,Instrument,Trade} from '../../../../../packages/contracts/src/market.ts';
import {liquidMinutes} from '../formations/liquidity.ts';
import {natrFromMinutes} from '../instrument-metrics.ts';
import {median,type Flow} from './book.ts';

const minute=60000;
type Bucket={at:number;bid:number;ask:number;trades:number;low:number;high:number};
export class Tape{
  private seconds:Bucket[]=[];
  private fills=new Map<string,Flow['fills'][number]>();
  start=0;
  last=0;
  observe(t:Trade,selected:boolean){
    if(t.buyerMaker===undefined)return;
    const at=Math.floor(t.eventAt/1000);
    if(!this.start)this.start=t.eventAt;
    this.last=Math.max(this.last,t.eventAt);
    const index=at%901;
    let b=this.seconds[index];
    if(!b||b.at!==at)b=this.seconds[index]={at,bid:0,ask:0,trades:0,low:+t.price,high:+t.price};
    b.low=Math.min(b.low,+t.price);b.high=Math.max(b.high,+t.price);
    b[t.buyerMaker?'bid':'ask']+=+t.quoteTurnover;
    b.trades++;
    if(selected){
      const key=at+'/'+(t.buyerMaker?+t.price:-t.price);
      const fill=this.fills.get(key);
      if(fill){
        fill[1]+=+t.quoteTurnover;
        fill[3]=Math.max(fill[3]!,t.eventAt);
      }else if(this.fills.size<20000)this.fills.set(key,[+t.price,+t.quoteTurnover,t.buyerMaker,t.eventAt]);
    }
  }
  read(now:number,minutes:number){
    const len=Math.max(1,Math.min(minutes,Math.floor((now-this.start)/minute)));
    const bid=Array<number>(len).fill(0),ask=bid.slice();
    let trades=0;
    const end=Math.floor(now/1000);
    for(const b of this.seconds){
      if(!b)continue;
      const i=Math.floor((end-1-b.at)/60);
      if(i<0||i>=len)continue;
      bid[i]+=b.bid;ask[i]+=b.ask;
      if(!i)trades+=b.trades;
    }
    return {bid:Math.max(bid[0],median(bid)),ask:Math.max(ask[0],median(ask)),trades};
  }
  rangePct(now:number,minutes:number){
    const end=Math.floor(now/1000);
    let low=Infinity,high=0;
    for(let second=end-minutes*60;second<end;second++){
      const b=this.seconds[second%901];
      if(b?.at!==second)continue;
      low=Math.min(low,b.low);high=Math.max(high,b.high);
    }
    return high>low&&low>0?(high-low)*100/low:0;
  }
  take(){
    const fills=[...this.fills.values()];
    this.fills.clear();
    return fills;
  }
}
export function activity(item:Instrument,bars:readonly Bar[],tape:Tape,now:number,c:DensityConfig){
  if(Number(item.turnover24h)<c.day||bars.length<30||bars.at(-1)!.openAt<now-125000)return;
  if(c.quality&&!liquidMinutes(bars))return;
  const natr=natrFromMinutes(bars,Math.floor((bars.at(-1)!.openAt+minute)/300000)*300000);
  if((natr??0)<c.natr)return;
  const turnover=(rows:readonly Bar[])=>rows.reduce((s,b)=>s+Number(b.turnover),0);
  const recent=turnover(bars.slice(-15));
  if(recent<c.quarter)return;
  const surge=Math.min(5,recent/Math.max(1,turnover(bars.slice(-30,-15))));
  const trades=tape.read(now,1).trades;
  return {symbol:item.symbol,score:Math.log1p(natr??0)*Math.log1p(recent)*Math.log1p(trades)*(1+surge/5)};
}

// The wide tier can start from observed trades without waiting for eight hours of chart history.
export function broadActivity(item:Instrument,bars:readonly Bar[]|undefined,tape:Tape,now:number,c:DensityConfig){
  if(c.scope!=='wide'||now-tape.start<minute||now-tape.last>30000)return;
  if(c.quality&&bars&&bars.length>=30&&bars.at(-1)!.openAt>=now-125000&&!liquidMinutes(bars))return;
  const {bid,ask,trades}=tape.read(now,1);
  if(trades<c.minuteTrades||bid+ask<c.minuteTurnover)return;
  const score=Math.log1p(bid+ask)*Math.log1p(trades)*Math.log1p(Number(item.turnover24h)||0);
  return {symbol:item.symbol,score};
}

export function rotate(ranked:string[],previous:Map<string,number>,available:Set<string>,now:number,c:DensityConfig,priority=0){
  const next=new Map<string,number>();
  for(const s of c.pins)if(available.has(s)&&next.size<c.limit)next.set(s,now);
  // A new In Play symbol can replace a broad-tier one even during its grace period.
  for(const s of ranked.slice(0,priority))if(available.has(s)&&next.size<c.limit)next.set(s,now);
  const remaining=ranked.filter(s=>!next.has(s)&&available.has(s));
  const eligible=new Set(remaining.slice(0,c.limit-next.size));
  for(const [s,last] of previous){
    if(!available.has(s)||next.has(s)||next.size>=c.limit)continue;
    if(eligible.has(s))next.set(s,now);
    else if(now-last<c.graceMin*minute)next.set(s,last);
  }
  for(const s of remaining){
    if(next.size>=c.limit)break;
    if(available.has(s))next.set(s,now);
  }
  return next;
}

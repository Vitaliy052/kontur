import {Decimal} from '../market/decimal.ts';
import type {DecimalValue} from '../market/decimal.ts';
import {Timeline} from '../market/windows.ts';
import type {Settings} from '../../../../packages/contracts/src/settings.ts';

type PricePoint={time:number;price:string};
type Extreme=PricePoint&{value:Decimal};
class ExtremeWindow {
  private entries:Extreme[]=[];
  private head=0;
  private direction:1|-1;
  constructor(direction:1|-1) {this.direction=direction;}
  add(point:Extreme) {
    while(this.entries.length>this.head && this.entries.at(-1)!.value.cmp(point.value)*this.direction>=0) this.entries.pop();
    this.entries.push(point);
  }
  prune(time:number) {
    while(this.head<this.entries.length&&this.entries[this.head].time<time) this.head++;
    if(this.head>1024&&this.head*2>=this.entries.length) {
      this.entries=this.entries.slice(this.head);
      this.head=0;
    }
  }
  at(time:number) {
    // Only add() expires observations. A shorter query must not shrink the next window.
    let left=this.head,right=this.entries.length;
    if(this.entries[left]?.time>=time)return this.entries[left].price;
    while(left<right){
      const middle=Math.floor((left+right)/2);
      if(this.entries[middle].time<time)left=middle+1;
      else right=middle;
    }
    return this.entries[left]?.price;
  }
}
export class PriceWindow {
  private samples=new Timeline<PricePoint>();
  private low=new ExtremeWindow(1);
  private high=new ExtremeWindow(-1);
  private rangeFrom=-Infinity;
  add(time:number,price:string,horizon=86400_000,rangeMs=300_000) {
    const last=this.samples.last();
    if(last && time<last.time) return false;
    const same=last && Math.floor(last.time/1000)===Math.floor(time/1000);
    if(same) {
      last.time=time;
      last.price=price;
    } else this.samples.push({time,price});
    this.samples.trim(time-horizon-30_000);
    const observation={time,price,value:new Decimal(price)};
    this.rangeFrom=Math.max(this.rangeFrom,time-rangeMs);
    this.low.prune(this.rangeFrom);
    this.high.prune(this.rangeFrom);
    this.low.add(observation);
    this.high.add(observation);
    return true;
  }
  reference(time:number,ageMs:number) {
    const point=this.samples.floor(time);
    return point && time-point.time<=ageMs?point:undefined;
  }
  range(from:number,to:number) {
    if(from<this.rangeFrom||(this.samples.last()?.time??Infinity)>to) return null;
    const low=this.low.at(from);
    const high=this.high.at(from);
    return low&&high?{low,high}:null;
  }
}
export function percentChange(value:DecimalValue,base:DecimalValue) {
  const denominator=new Decimal(base);
  return denominator.gt(0)?new Decimal(value).minus(denominator).times(100).div(denominator):null;
}
export function priceResult(window:PriceWindow,at:number,price:string,observedAt:number,config:Settings['price_fast'],drop:boolean) {
  if(!config.enabled) return undefined;
  const target=at-config.windowSec*1000;
  if(observedAt>target) return undefined;
  const reference=window.reference(target,config.referenceAgeSec*1000);
  if(!reference) return undefined;
  const percent=percentChange(price,reference.price);
  if(percent===null) return undefined;
  if((drop?percent.neg():percent).lt(config.percent)) return null;
  return {percent:percent.toFixed(),price,reference:reference.price,referenceAt:reference.time,
    windowMs:at-reference.time,threshold:config.percent};
}
export function priceEvidence(...args:Parameters<typeof priceResult>) {return priceResult(...args)??null;}

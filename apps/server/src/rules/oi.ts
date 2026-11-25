import {Decimal} from '../market/decimal.ts';
import {median} from './volume.ts';
import {percentChange} from './price.ts';
import type {OiPoint} from '../../../../packages/contracts/src/wire.ts';
import type {Settings} from '../../../../packages/contracts/src/settings.ts';

export function freshOi(point:OiPoint|null|undefined,at:number,ageMs:number):point is OiPoint & {mark:string;markAt:number} {
  return !!point && point.mark!==null && point.markAt!==null && point.time<=at && point.markAt<=at &&
    at-point.time<=ageMs && at-point.markAt<=ageMs && new Decimal(point.mark).gt(0);
}
export function oiBackground(points:OiPoint[],windowMs:number,ageMs:number) {
  const values:Decimal[]=[];
  let ref=0;
  for(let i=1;i<points.length;i++) {
    const current=points[i];
    const target=current.time-windowMs;
    while(ref<i-1&&points[ref+1].time<=target) ref++;
    const base=points[ref];
    if(base.time>target || target-base.time>ageMs) continue;
    const value=percentChange(current.base,base.base);
    if(value) values.push(value.abs());
  }
  return values.length>=12?Decimal.max('0.1',median(values)):null;
}
export function oiResult(current:OiPoint|null|undefined,reference:OiPoint|null|undefined,at:number,
    config:Settings['oi'],history:OiPoint[]) {
  const target=at-config.windowSec*1000;
  if(!config.enabled || !freshOi(current,at,config.maxAgeSec*1000) || !reference ||
    reference.time>target || target-reference.time>config.referenceAgeSec*1000) return undefined;
  const percent=percentChange(current.base,reference.base);
  if(percent===null) return undefined;
  const change=new Decimal(current.base).minus(reference.base);
  const delta=change.times(current.mark);
  if(change.lte(0)||percent.lt(config.percent)||delta.lt(config.minimum)) return null;
  let norm:Decimal|null=null;
  if(new Decimal(config.multiplier).gt(0)) {
    norm=oiBackground(history.filter(p=>p.time<=target&&p.time>=target-config.basisSec*1000),
      config.windowSec*1000,config.referenceAgeSec*1000);
    if(!norm) return undefined;
    if(percent.lt(norm.times(config.multiplier))) return null;
  }
  return {percent:percent.toFixed(),deltaUsdt:delta.toFixed(),value:current.base,reference:reference.base,
    referenceAt:reference.time,measurementAt:current.time,mark:current.mark,markAt:current.markAt,normPct:norm?.toFixed()??null,
    multiplier:config.multiplier,windowMs:current.time-reference.time,minimum:config.minimum};
}
export function oiEvidence(...args:Parameters<typeof oiResult>) {return oiResult(...args)??null;}

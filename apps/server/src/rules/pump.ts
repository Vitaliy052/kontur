import {Decimal} from '../market/decimal.ts';
import {freshOi} from './oi.ts';
import {percentChange} from './price.ts';
import type {OiPoint} from '../../../../packages/contracts/src/wire.ts';
import type {Settings} from '../../../../packages/contracts/src/settings.ts';

type Input={at:number;price:string;reference:string;currentOi:OiPoint|null|undefined;referenceOi:OiPoint|null|undefined;volume:string;baseline:string};
export function pumpEvidence(input:Input,config:Settings['pump'],maxAgeSec:number) {
  const {at,price,reference,currentOi,referenceOi,volume,baseline}=input;
  if(!config.enabled||!freshOi(currentOi,at,maxAgeSec*1000)||!referenceOi) return null;
  const percent=percentChange(price,reference);
  const oiPercent=percentChange(currentOi.base,referenceOi.base);
  const base=new Decimal(baseline);
  if(!percent||!oiPercent||base.lte(0)) return null;
  const total=new Decimal(volume);
  const delta=new Decimal(currentOi.base).minus(referenceOi.base).times(currentOi.mark);
  if(percent.lt(config.percent)||oiPercent.lt(config.oiPercent)||total.lt(base.times(config.volumeMultiplier))||delta.lt(config.minimum)) return null;
  return {percent:percent.toFixed(),volumeMultiple:total.div(base).toFixed(),turnover:volume,baseline,
    oiPercent:oiPercent.toFixed(),deltaUsdt:delta.toFixed(),price,reference,windowMs:config.windowSec*1000,method:'candle-median'};
}
export type PumpEpisode={
  id:string;instrumentId:string;at:number;p0:string;signalPrice:string;peak:string;peakAt:number;low:string;
  lastAt:number;closedAt:number|null;coolUntil:number|null;reason:'pullback'|'timeout'|null;
  config:Settings['pump'];marks:Record<string,{price:string|null;at:number}>;
  coverageGap:boolean;maxFromSignal:string;maxFromStart:string;minFromSignal:string;
};
export function createPump(id:string,instrumentId:string,at:number,p0:string,signalPrice:string,config:Settings['pump']):PumpEpisode {
  return {id,instrumentId,at,p0,signalPrice,peak:signalPrice,peakAt:at,low:signalPrice,lastAt:at,
    closedAt:null,coolUntil:null,reason:null,config,marks:{},coverageGap:false,maxFromSignal:'0',maxFromStart:percentChange(signalPrice,p0)?.toFixed()??'0',minFromSignal:'0'};
}
export function trackPump(current:PumpEpisode,price:string|null,at:number):PumpEpisode {
  if(current.closedAt!==null||at<=current.lastAt) return current;
  const live=price===null?null:new Decimal(price);
  const next={...current,lastAt:at,marks:{...current.marks}};
  const peak=new Decimal(current.peak);
  const end=current.at+current.config.trackingSec*1000;
  if(live && at<=end) {
    if(live.gt(peak)) {next.peak=live.toFixed();next.peakAt=at;}
    next.low=Decimal.min(current.low,live).toFixed();
  }
  for(const minute of [5,15,30,60]) {
    const markAt=current.at+minute*60_000;
    if(markAt<=end&&at>=markAt&&!next.marks[minute]) {
      next.marks[minute]={price:live&&at-markAt<=5000?live.toFixed():null,at:markAt};
    }
  }
  next.maxFromSignal=percentChange(next.peak,next.signalPrice)?.toFixed()??'0';
  next.maxFromStart=percentChange(next.peak,next.p0)?.toFixed()??'0';
  next.minFromSignal=percentChange(next.low,next.signalPrice)?.toFixed()??'0';
  const nextPeak=new Decimal(next.peak);
  const threshold=nextPeak.minus(nextPeak.minus(next.p0).times(next.config.retracePercent).div(100));
  if(live&&at<=end&&live.lte(threshold)) {
    next.closedAt=at;next.reason='pullback';
  } else if(at>=end) {
    next.closedAt=end;next.reason='timeout';
  }
  if(next.closedAt!==null) next.coolUntil=next.closedAt+next.config.cooldownSec*1000;
  return next;
}

import {Decimal} from './decimal.ts';
import {intervalMs} from '../../../../packages/contracts/src/market.ts';
import type {Bar} from '../../../../packages/contracts/src/market.ts';
import type {RuleId,Settings} from '../../../../packages/contracts/src/settings.ts';
import type {Evidence,LiqPoint,OiPoint} from '../../../../packages/contracts/src/wire.ts';
import type {MarketObservation} from '../exchanges/adapter.ts';
import {PriceWindow,priceResult} from '../rules/price.ts';
import {freshOi,oiBackground,oiResult} from '../rules/oi.ts';
import {liquidationResult} from '../rules/liquidations.ts';
import {pumpEvidence} from '../rules/pump.ts';
import {median} from '../rules/volume.ts';
import {Timeline} from './windows.ts';

const priceRules=['price_fast','price_slow','drop_fast','drop_slow'] as const;
export type RuleDecision={rule:RuleId;evidence:Evidence|null|undefined};
export class RuleState {
  readonly price=new PriceWindow();
  readonly oi=new Timeline<OiPoint>();
  readonly active=new Set<RuleId>();
  observedAt:number;
  private liquidationObservedAt:number;
  private marks=new Timeline<{time:number;price:string}>();
  private liquidations=new Timeline<LiqPoint>();
  private liqMinutes=new Map<number,LiqPoint>();
  lastMarketAt=0;
  lastPrice:{time:number;price:string}|undefined;
  lastOi:OiPoint|undefined;
  lastLiq:LiqPoint|undefined;

  constructor(at:number,history:OiPoint[]=[],active:RuleId[]=[]) {
    this.observedAt=at;
    this.liquidationObservedAt=at;
    for(const point of history) this.oi.push(point);
    for(const rule of active) this.active.add(rule);
  }
  consume(input:MarketObservation,settings:Settings) {
    this.lastMarketAt=Math.max(this.lastMarketAt,input.eventAt);
    this.lastOi=undefined;
    this.lastLiq=undefined;
    if(input.kind==='trade') {
      const horizon=Math.max(...priceRules.map(rule=>settings[rule].windowSec),settings.liq.rangeSec,settings.pump.windowSec)*1000;
      if(this.price.add(input.eventAt,input.price,horizon,settings.liq.rangeSec*1000)) this.lastPrice={time:input.eventAt,price:input.price};
      return;
    }
    if(input.kind==='mark') {
      this.marks.push({time:input.eventAt,price:input.price});
      this.marks.trim(input.eventAt-180_000);
      return;
    }
    if(input.kind==='oi') {
      const p=input.point;
      const observed=this.marks.floor(p.time);
      const cached=observed && observed.time>=(p.markAt??-1)?observed:undefined;
      const point={...p,mark:cached?.price??p.mark,markAt:cached?.time??p.markAt};
      if(this.oi.push(point)) {
        this.oi.trim(p.time-Math.max(2*settings.oi.windowSec+settings.oi.basisSec,settings.pump.windowSec+settings.oi.referenceAgeSec)*1000);
        this.lastOi=point;
      }
      return;
    }
    if(input.eventAt<Math.max(this.observedAt,this.liquidationObservedAt)) return;
    const prev=this.liquidations.last();
    if(prev && input.eventAt<prev.time) return;
    const now=input.point;
    const same=prev?.time===now.time;
    const combined=same ? sumLiq(prev,now,now.time):now;
    this.liquidations.push(combined);
    this.liquidations.trim(input.eventAt-settings.liq.windowSec*1000);
    const minute=Math.floor(now.time/60_000)*60_000;
    this.lastLiq=sumLiq(this.liqMinutes.get(minute)??{time:minute,long:'0',short:'0'},now,minute);
    this.liqMinutes.set(minute,this.lastLiq);
    for(const t of this.liqMinutes.keys()) if(t<minute-2*86400_000) this.liqMinutes.delete(t);
  }
  panels(from:number,before:number) {
    return {oi:this.oi.between(from,before-1),liq:[...this.liqMinutes.values()].filter(x=>x.time>=from&&x.time<before)};
  }
  restoreMinutes(points:LiqPoint[]) {
    for(const point of points) this.liqMinutes.set(point.time,point);
  }
  resetLiquidations(at:number) {
    this.liquidationObservedAt=Math.max(this.liquidationObservedAt,at);
    this.liquidations=new Timeline<LiqPoint>();
  }
  ready(rule:Exclude<RuleId,'volume'>,settings:Settings) {
    if(!settings[rule].enabled||!this.lastMarketAt) return false;
    const at=this.lastMarketAt;
    if(rule==='pump') {
      const target=at-settings.pump.windowSec*1000;
      return this.observedAt<=target && !!this.price.reference(target,settings.price_slow.referenceAgeSec*1000) &&
        freshOi(this.oi.floor(at),at,settings.oi.maxAgeSec*1000)&&!!this.oiReference(target,settings);
    }
    if(rule==='oi') {
      const target=at-settings.oi.windowSec*1000;
      return freshOi(this.oi.floor(at),at,settings.oi.maxAgeSec*1000)&&!!this.oiReference(target,settings)&&
        (Number(settings.oi.multiplier)===0||!!oiBackground(this.oi.between(target-settings.oi.basisSec*1000,target),
          settings.oi.windowSec*1000,settings.oi.referenceAgeSec*1000));
    }
    if(rule==='liq') {
      return Math.max(this.observedAt,this.liquidationObservedAt)<=at-settings.liq.windowSec*1000 &&
        (Number(settings.liq.minimum)>0||Number(settings.liq.oiPercent)>0) &&
        (Number(settings.liq.oiPercent)===0||freshOi(this.oi.floor(at),at,settings.oi.maxAgeSec*1000)) &&
        (Number(settings.liq.rangePercent)===0||(this.observedAt<=at-settings.liq.rangeSec*1000&&!!this.price.range(at-settings.liq.rangeSec*1000,at)));
    }
    const target=at-settings[rule].windowSec*1000;
    return this.observedAt<=target&&!!this.price.reference(target,settings[rule].referenceAgeSec*1000);
  }
  decisions(input:MarketObservation,settings:Settings):RuleDecision[] {
    const at=input.eventAt;
    const decisions:RuleDecision[]=[];
    if(input.kind==='trade' && this.lastPrice?.time===at) {
      for(const rule of priceRules) decisions.push({rule,evidence:priceResult(this.price,at,input.price,this.observedAt,settings[rule],rule.startsWith('drop'))});
    }
    const oi=this.oi.last();
    if(input.kind==='oi' && this.lastOi) {
      decisions.push({rule:'oi',evidence:oiResult(oi,this.oiReference(at-settings.oi.windowSec*1000,settings),at,settings.oi,
        Number(settings.oi.multiplier)>0?this.oi.between(at-(settings.oi.basisSec+settings.oi.windowSec)*1000,at-settings.oi.windowSec*1000):[])});
    }
    const liq=this.liquidationDecision(at,settings);
    if(liq!==undefined) decisions.push({rule:'liq',evidence:liq});
    return decisions;
  }
  baseline(rule:Exclude<RuleId,'volume'|'pump'>,settings:Settings) {
    if(!settings[rule].enabled) return null;
    if(rule==='liq') return this.lastMarketAt?this.liquidationDecision(this.lastMarketAt,settings):undefined;
    if(rule==='oi') {
      const current=this.oi.last();
      if(!current) return undefined;
      const at=current.time;
      return oiResult(current,this.oiReference(at-settings.oi.windowSec*1000,settings),at,settings.oi,
        this.oi.between(at-(settings.oi.basisSec+settings.oi.windowSec)*1000,at-settings.oi.windowSec*1000));
    }
    const last=this.lastPrice;
    return last?priceResult(this.price,last.time,last.price,this.observedAt,settings[rule],rule.startsWith('drop')):undefined;
  }
  liquidationDecision(at:number,settings:Settings) {
    const liqSince=at-settings.liq.windowSec*1000;
    const observedAt=Math.max(this.observedAt,this.liquidationObservedAt);
    if(observedAt>liqSince) return undefined;
    if(!this.liquidations.last()||this.liquidations.last()!.time<=liqSince) return null;
    const rangeSince=at-settings.liq.rangeSec*1000;
    const latest=this.oi.floor(at);
    const mark=this.marks.floor(at);
    const oi=latest&&mark&&mark.time>(latest.markAt??-1)?{...latest,mark:mark.price,markAt:mark.time}:latest;
    return liquidationResult(this.liquidations.between(liqSince,at),oi??null,
      this.observedAt<=rangeSince?this.price.range(rangeSince,at):null,at,observedAt,settings.liq,settings.oi.maxAgeSec);
  }
  pump(at:number, settings:Settings,bars:Bar[]) {
    if(!settings.pump.enabled) return null;
    const target=at-settings.pump.windowSec*1000;
    if(this.observedAt>target || !this.lastPrice || this.lastPrice.time>at ||
      at-this.lastPrice.time>settings.price_fast.referenceAgeSec*1000) return undefined;
    const reference=this.price.reference(target,settings.price_slow.referenceAgeSec*1000);
    const current=bars.at(-1);
    if(!current || !reference) return undefined;
    const n=Math.ceil(settings.pump.windowSec*1000/intervalMs);
    const window=bars.slice(-n);
    if(window.length<n||!window.every((bar,i)=>bar.quality!=='partial' && bar.openAt===current.openAt-(n-i-1)*intervalMs)) return undefined;
    const basis=bars.slice(0,-n).slice(-20).filter((bar,i,arr)=>bar.final&&bar.quality!=='partial'&&bar.openAt===window[0].openAt-(arr.length-i)*intervalMs);
    if(basis.length<10) return undefined;
    const base=median(basis.map(bar=>new Decimal(bar.turnover))).times(n);
    const volume=Decimal.sum(...window.map(bar=>bar.turnover));
    const openInterest=this.oi.floor(at);
    const mark=this.marks.floor(at);
    const currentOi=openInterest&&mark&&mark.time>(openInterest.markAt??-1)
      ? {...openInterest,mark:mark.price,markAt:mark.time}:openInterest;
    return pumpEvidence({at,price:this.lastPrice.price,reference:reference.price,currentOi,
      referenceOi:this.oiReference(target,settings),volume:volume.toFixed(),baseline:base.toFixed()},settings.pump,settings.oi.maxAgeSec);
  }
  private oiReference(target:number,settings:Settings) {
    const ref=this.oi.floor(target);
    return ref && target-ref.time<=settings.oi.referenceAgeSec*1000?ref:undefined;
  }
}
function sumLiq(a:LiqPoint,b:LiqPoint,time:number):LiqPoint {
  return {time,long:new Decimal(a.long).plus(b.long).toFixed(),short:new Decimal(a.short).plus(b.short).toFixed()};
}

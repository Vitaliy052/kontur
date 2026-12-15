import {Decimal} from './decimal.ts';
import {bucket,intervalMs} from '../../../../packages/contracts/src/market.ts';
import type {Bar,Trade} from '../../../../packages/contracts/src/market.ts';

export class CandleSeries {
  readonly bars=new Map<number,Bar>();
  current:Bar|undefined;
  private observedAt:number;
  private lastAt=-1;
  private seen=new Map<string,number>();
  private edges=new Map<number,{first:number;last:number}>();
  private lastCleanup=-1;
  private forgottenThrough=-1;
  private onOverflow?:()=>void;

  constructor(history:Bar[],observedAt:number,onOverflow?:()=>void) {
    this.onOverflow=onOverflow;
    this.observedAt=observedAt;
    this.mergeHistory(history);
  }
  mergeHistory(history:Bar[]) {
    const changed:Bar[]=[];
    for(const bar of history) if(bar.final && bar.quality==='complete' && bar.openAt!==this.current?.openAt) {
      const old=this.bars.get(bar.openAt);
      const authoritative=old?{...bar,revision:Math.max(old.revision+1,bar.revision)}:bar;
      this.bars.set(bar.openAt,authoritative);
      changed.push(authoritative);
    }
    return changed;
  }
  interrupt(observedAt:number) {
    const partial=this.current?{...this.current,quality:'partial' as const,revision:this.current.revision+1}:undefined;
    if(partial) this.bars.set(partial.openAt,partial);
    this.current=undefined;
    this.observedAt=observedAt;
    return partial;
  }
  isLate(trade:Trade) {return trade.eventAt<this.lastAt;}
  before(t:number,limit=500):Bar[] {
    return [...this.bars.values()].filter(bar=>bar.openAt<t).sort((a,b)=>a.openAt-b.openAt).slice(-limit);
  }
  chart(limit:number,before=Infinity) {
    return this.before(before,limit);
  }
  apply(t:Trade):Bar[] {
    const at=bucket(t.eventAt);
    if(t.eventAt<this.observedAt && at!==bucket(this.observedAt)) return [];
    if(this.seen.has(t.tradeId) || at<this.lastCleanup-2*intervalMs) return [];
    if(at>this.lastCleanup){
      this.lastCleanup=at;
      for(const [id,time] of this.seen) if(time<at-2*intervalMs) this.seen.delete(id);
      for(const time of this.bars.keys()) if(time<at-1200*intervalMs) this.bars.delete(time);
      for(const time of this.edges.keys()) if(time<at-2*intervalMs) this.edges.delete(time);
    }
    // Bound memory during bursts. Outside the retained window a late fill
    // cannot be distinguished from a replay, so defer correction to REST.
    if(this.seen.size>=200_000) {
      for(const [id,time] of this.seen) {
        this.forgottenThrough=Math.max(this.forgottenThrough,time);
        this.seen.delete(id);
        if(this.seen.size<=180_000) break;
      }
      this.onOverflow?.();
    }
    if(t.eventAt<=this.forgottenThrough) {
      const bar=this.bars.get(at);
      if(!bar || bar.quality==='partial' || (bar.final && bar.revision===0)) return [];
      const partial={...bar,quality:'partial' as const,revision:bar.revision+1};
      this.bars.set(at,partial);
      if(this.current===bar) this.current=partial;
      return [partial];
    }
    this.seen.set(t.tradeId,t.eventAt);
    if(t.eventAt<this.lastAt) return this.correct(t,at);
    this.lastAt=t.eventAt;
    const changed:Bar[]=[];
    let current=this.current;
    if(current && current.openAt<at) {
      const closed={...current,final:true,revision:current.revision+1};
      changed.push(closed);
      for(let openAt=Math.max(closed.openAt+intervalMs,at-600*intervalMs); openAt<at;openAt+=intervalMs) {
        changed.push({openAt,open:closed.close,high:closed.close,low:closed.close,close:closed.close,turnover:'0',quality:'complete',final:true,revision:1});
      }
      current=undefined;
    }
    const price=new Decimal(t.price);
    const edge=this.edges.get(at);
    this.edges.set(at,{first:edge?.first??t.eventAt,last:t.eventAt});
    const next:Bar=current ? {...current,close:t.price,lastTradeAt:t.eventAt,high:Decimal.max(current.high,price).toFixed(),low:Decimal.min(current.low,price).toFixed(),
      turnover:new Decimal(current.turnover).plus(t.quoteTurnover).toFixed(),revision:current.revision+1}
      : {openAt:at,open:t.price,high:t.price,low:t.price,close:t.price,lastTradeAt:t.eventAt,turnover:t.quoteTurnover,final:false,
        quality:this.observedAt<=at?'complete':'partial',revision:(this.bars.get(at)?.revision??0)+1};
    changed.push(next);
    for(const bar of changed) this.bars.set(bar.openAt,bar);
    this.current=next;
    return changed;
  }
  private correct(trade:Trade,at:number) {
    const old=this.bars.get(at);
    if(!old || (old.revision===0 && old.final) || at<this.lastCleanup-2*intervalMs) return [];
    const edge=this.edges.get(at);
    const first=edge?.first??trade.eventAt;
    const last=edge?.last??trade.eventAt;
    this.edges.set(at,{first:Math.min(first,trade.eventAt),last:Math.max(last,trade.eventAt)});
    const corrected:Bar={...old,open:trade.eventAt<=first?trade.price:old.open,close:trade.eventAt>last?trade.price:old.close,
      high:Decimal.max(old.high,trade.price).toFixed(),low:Decimal.min(old.low,trade.price).toFixed(),
      turnover:new Decimal(old.turnover).plus(trade.quoteTurnover).toFixed(),revision:old.revision+1,quality:old.quality==='partial'?'partial':'corrected'};
    this.bars.set(at,corrected);
    if(this.current?.openAt===at) this.current=corrected;
    return [corrected];
  }
}

import {passesTrendFilters,type TrendFilters,type TrendLeg,type TrendReading} from '../../../../../packages/contracts/src/formations.ts';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {detectTrend} from './trend.ts';
import {liquidMinutes} from './liquidity.ts';

const minute=60000,day=1440;
export const depth=540;
type Reading=TrendReading&{at:number;restored:boolean};

// Keep the original confirmation across new extremes, stage changes and refits
// of the start. Disjoint legs in the same direction are separate movements.
function overlaps(a:TrendLeg,b:TrendLeg){
  return a.direction===b.direction&&a.startAt<b.extremeAt&&b.startAt<a.extremeAt;
}

export class TrendSightings {
  private leg?:TrendLeg;
  private readings:Reading[]=[];
  private recovering=false;

  observe(leg:TrendLeg,at:number,turnover15:number,turnover24h:number|null,restored=false){
    if(this.leg&&!overlaps(this.leg,leg))this.readings=[];
    this.leg=leg;
    const last=this.readings.at(-1);
    if(last?.at===at&&last.turnover24h===turnover24h)return;
    this.readings.push({at,move:leg.move,turnover15,turnover24h,restored});
  }

  first(filters:TrendFilters){
    const hit=this.recovering?undefined:this.readings.find(r=>passesTrendFilters(r,filters));
    return {firstSeen:hit?.at??null,restored:hit?.restored??false};
  }

  // Only for a trend already in progress on cold start. Never apply today's
  // catalogue turnover to an earlier candle, or replay a high backwards.
  async restore(seed:readonly Bar[],load:(before:number,count:number)=>Promise<Bar[]>){
    const leg=this.leg,live=this.readings;
    if(!leg||live.length!==1||seed.length!==depth||this.recovering)return;
    this.recovering=true;
    try{
      const older=await load(seed[0].openAt,day);
      if(this.readings!==live)return;
      const all=older.concat(seed);
      if(older.length!==day||all.some((b,i)=>!b.final||b.quality==='partial'||(i&&b.openAt!==all[i-1].openAt+minute)))return;
      const rows=all.map(b=>({at:b.openAt,close:+b.close}));
      const sums=[0];
      for(const b of all)sums.push(sums.at(-1)!+Number(b.turnover));
      const prior=new TrendSightings();
      let deadline=performance.now()+3;
      for(let end=day+1;end<all.length;end++){
        if(performance.now()>=deadline){
          await new Promise<void>(resolve=>setImmediate(resolve));
          if(this.readings!==live)return;
          deadline=performance.now()+3;
        }
        if(!liquidMinutes(all.slice(end-30,end)))continue;
        const found=detectTrend(rows.slice(end-depth,end));
        if(found)prior.observe(found,all[end-1].openAt+minute,sums[end]-sums[end-15],sums[end]-sums[end-day],true);
      }
      if(prior.leg&&overlaps(prior.leg,leg))this.readings=prior.readings.concat(live);
    }finally{this.recovering=false;}
  }
}

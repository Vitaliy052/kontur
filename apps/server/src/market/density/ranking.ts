import type {DensityCandidate,DensityConfig,DensityLevel,DensityReach,HiddenDensity,ScoreParts} from '../../../../../packages/contracts/src/density.ts';

export function similar(a:number,b:number,tolerance:number){
  return Math.abs(a-b)<=Math.max(a,b)*(tolerance/100+1e-10);
}

// Compare only confirmed zones in the same order book, before applying the score or display cap.
function patterns(rows:DensityCandidate[],c:DensityConfig,now:number,lastMirror:Map<string,number>){
  const flags=new Map<string,HiddenDensity['reason']>();
  if(!c.makerFilter||!c.mirror||!c.mirrorMemorySec)lastMirror.clear();
  if(!c.makerFilter)return flags;
  const bids=rows.filter(l=>l.side==='bid'),asks=rows.filter(l=>l.side==='ask');
  if(c.ladder){
    for(const side of [bids,asks]){
      side.sort((a,b)=>a.distance-b.distance);
      for(let i=0;i<=side.length-c.ladderSize;i++){
        const run=side.slice(i,i+c.ladderSize);
        const sizes=run.map(l=>l.amount);
        if(!similar(Math.min(...sizes),Math.max(...sizes),c.sizeTolerance))continue;
        const gaps=run.slice(1).map((l,j)=>Math.abs(l.price-run[j].price));
        if(similar(Math.min(...gaps),Math.max(...gaps),c.stepTolerance)){
          for(const row of run)flags.set(row.id,'ladder');
        }
      }
    }
  }
  if(c.mirror){
    for(const bid of bids)for(const ask of asks){
      if(similar(bid.distance,ask.distance,c.mirrorTolerance)&&similar(bid.amount,ask.amount,c.sizeTolerance)){
        flags.set(bid.id,'mirror');flags.set(ask.id,'mirror');
        // Only a new observation of symmetry can extend the timer.
        if(c.mirrorMemorySec){
          lastMirror.set(bid.id,now);lastMirror.set(ask.id,now);
        }
      }
    }
  }
  if(c.following)for(const row of rows)if(row.moves>=c.moveCount)flags.set(row.id,'following');
  for(const [id,at] of lastMirror){
    if(now-at>=c.mirrorMemorySec*1000)lastMirror.delete(id);
    else if(!flags.has(id))flags.set(id,'mirrorMemory');
  }
  return flags;
}

function grade(row:DensityCandidate,c:DensityConfig,now:number,largest:number):DensityLevel{
  const sum=c.strengthWeight+c.ratioWeight+c.largestWeight+c.ageWeight+c.flowWeight+c.holdWeight+c.refillWeight;
  const points=(fraction:number,weight:number)=>Math.max(0,Math.min(1,fraction))*weight*100/sum;
  const parts:ScoreParts={
    strength:points(row.amount/row.threshold/c.strengthTarget,c.strengthWeight),
    ratio:points(row.ratio/c.ratioTarget,c.ratioWeight),
    largest:points(row.amount/largest,c.largestWeight),
    age:points((now-row.since)/1000/c.ageTarget,c.ageWeight),
    flow:points(row.flow>0?row.amount*60/row.flow/c.flowTarget:0,c.flowWeight),
    hold:points(row.heldSec/c.holdTarget,c.holdWeight),
    refill:points(row.refills/c.refillTarget,c.refillWeight),
    penalty:row.demoted?-c.pullPenalty:0,
  };
  const score=Math.max(0,Math.min(100,Math.round(Object.values(parts).reduce((a,b)=>a+b,0))));
  return {...row,score,parts};
}

export function distanceLimit(c:DensityConfig,natr5m:number|null,rangePct:number):DensityReach{
  // Both are observed ranges, not a forecast of travel time. A quiet tape cannot
  // inherit yesterday's volatility. Without history, rely only on observed trades.
  const maxDistance=Math.min(c.distance,c.distanceCap,rangePct*c.rangeMultiple,
    natr5m===null?Infinity:natr5m*c.natrMultiple);
  return {maxDistance,natr5m,rangePct};
}
export function rankBook(rows:DensityCandidate[],c:DensityConfig,now:number,reach?:DensityReach,lastMirror=new Map<string,number>()){
  const flags=patterns(rows,c,now,lastMirror);
  const largest=rows.reduce((max,row)=>Math.max(max,row.amount),0);
  const levels:DensityLevel[]=[],hidden:HiddenDensity[]=[];
  const sorted=rows.map(row=>grade(row,c,now,largest)).sort((a,b)=>
    b.score-a.score||Number(a.demoted)-Number(b.demoted)||a.distance-b.distance||a.since-b.since);
  for(const row of sorted){
    if(c.adaptiveDistance&&reach)row.reach=reach;
    const reason=flags.get(row.id)??(row.score<c.minScore?'score':
      row.reach&&row.distance>row.reach.maxDistance?'distance':
      c.perCoin&&levels.length>=c.perCoin?'limit':undefined);
    if(reason){
      const {id,instrument,side,price,amount,score}=row;
      const excluded:HiddenDensity={id,instrument,side,price,amount,score,reason,distance:row.distance,reach:row.reach};
      if(reason==='mirrorMemory')excluded.memoryLeftSec=Math.ceil((lastMirror.get(id)!+c.mirrorMemorySec*1000-now)/1000);
      hidden.push(excluded);
    }else levels.push(row);
  }
  return {levels,hidden};
}

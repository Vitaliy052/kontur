import {minTrendMove,type TrendLeg} from '../../../../../packages/contracts/src/formations.ts';
import type {Row} from './pivots.ts';

type Close=Pick<Row,'at'|'close'>;

function classify(rows:readonly Close[],age:number,sinceExtreme:number,size:number){
  const end=rows.length-1,peak=end-sinceExtreme;
  const extreme=rows[peak].close,distance=extreme-rows[end-age].close;
  let low=rows[end].close,high=low,deep=0;
  for(let i=end;i>=Math.max(end-age,end-15);i--){
    const price=rows[i].close;
    low=Math.min(low,price);
    high=Math.max(high,price);
    if(i>peak&&i>end-3&&(extreme-price)/distance>=.18)deep++;
  }
  // Two of the last three closes confirm a pullback. A deep move is immediate.
  const retraced=(extreme-rows[end].close)/distance;
  if(age>=20&&high-low<.035*Math.abs(distance))return 'pause';
  if(retraced>=.25||deep>=2&&retraced>=.12)return 'pullback';
  if(sinceExtreme>=15)return 'pause';
  return age<=25&&size<8?'early':'active';
}

// One pass per direction over uninterrupted closed minutes. For each possible
// start keep the best subsequent close and the path to it, excluding the retrace.
export function detectTrend(rows:readonly Close[]):TrendLeg|undefined{
  const end=rows.length-1;
  if(end<7)return;
  const last=rows[end].close;
  let best:TrendLeg|undefined,rank=0;
  for(const sign of [1,-1]){
    let peak=end,low=last,squares=0,largest=0,path=0,drawdown=0,path5=0;
    for(let i=end-1;i>=0;i--){
      const start=rows[i].close,extreme=rows[peak].close;
      if(sign*(start-extreme)>=0){
        peak=i;low=start;squares=largest=path=drawdown=path5=0;
        continue;
      }
      const step=Math.abs(rows[i+1].close-start);
      squares+=step*step;
      path+=step;
      largest=Math.max(largest,step);
      drawdown=Math.max(drawdown,sign*(start-low));
      if(sign*(start-low)<0)low=start;
      const duration=peak-i,age=end-i,sinceExtreme=end-peak;
      // Sum all five offsets so a new peak won't re-anchor the entire 5m path.
      path5+=Math.abs(rows[Math.min(i+5,peak)].close-start);
      if(duration<7||sign*(rows[i+1].close-start)<=0)continue;
      const distance=sign*(extreme-start),size=100*distance/start;
      if(size<minTrendMove||sinceExtreme>Math.min(180,30+size*5))continue;
      const retraced=sign*(extreme-last)/distance;
      if(retraced>.65||drawdown>.36*distance)continue;

      // Require follow-through beyond the biggest minute, even in a crash.
      // Compare it with the remaining minute-to-minute volatility.
      const rest=distance-largest,noise=Math.sqrt(Math.max(0,squares-largest*largest));
      const efficiency=distance/path;
      if(duration<8&&(size<4||efficiency<.85))continue;
      const decisive=efficiency>=.45||(size>=8&&efficiency>=.2);
      if(rest<.18*distance||efficiency<.14)continue;
      if(rest<(decisive?2:2.5)*noise){
        // Check the same path on a coarser scale before relaxing the noise gate.
        if(duration<10||rest<1.5*noise||(size<8&&efficiency<.35))continue;
        let coarse=path5;
        for(let j=1;j<5;j++)coarse+=Math.abs(rows[i+j].close-start);
        const required=rest<1.8*noise ? .8 : size>=8&&duration>=60 ? .4 : .6;
        if(5*distance/coarse<required)continue;
      }
      if(sign*(rows[i+Math.ceil(duration/3)].close-start)<.1*distance)continue;
      // Prefer the full leg, but avoid carrying an idle prelude into its age.
      // When an opposing leg qualifies, a move that has already given back
      // over half its range should not dominate solely due to its old peak.
      const strength=Math.abs(Math.log(extreme/start))/Math.pow(duration,.12)*(retraced>.5 ? .75 : 1);
      if(strength<=rank)continue;
      const stage=classify(rows,age,sinceExtreme,size);
      rank=strength;
      best={direction:sign===1?'up':'down',stage,startAt:rows[i].at,extremeAt:rows[peak].at,
        move:sign*size,change:100*(last-start)/start,age,sinceExtreme};
    }
  }
  return best;
}

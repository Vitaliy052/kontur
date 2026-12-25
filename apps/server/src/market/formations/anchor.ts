import {contextMinutes,type AnchorRule,type Pivot} from '../../../../../packages/contracts/src/formations.ts';
import type {Row} from './pivots.ts';

// Require the tip of a visible swing. A nearby repeated high or low is allowed.
export function strongAnchor(rows:Row[],a:Pivot,age:number,rule:AnchorRule){
  const start=a.i-contextMinutes(age),end=a.i+age;
  const atr=rows[a.i]?.atr;
  if(start<0||!atr||end>=rows.length)return false;
  const sign=a.side==='support'?1:-1;
  let approach=0,reaction=0;
  for(let i=start;i<=end;i++){
    const r=rows[i];
    const extreme=sign===1?r.low:r.high;
    if(sign*(a.price-extreme)>rule.maxGapATR*atr+Number.EPSILON*a.price*4)return false;
    const move=sign*(r.close-a.price);
    if(i<a.i&&i>=a.i-15)approach=Math.max(approach,move);
    if(i>a.i&&i<=a.i+15)reaction=Math.max(reaction,move);
  }
  return Math.min(approach,reaction)>=rule.minMoveATR*atr;
}

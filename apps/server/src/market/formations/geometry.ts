import {Decimal} from 'decimal.js';
import type {Line,Pivot,Profile} from '../../../../../packages/contracts/src/formations.ts';
import type {Row} from './pivots.ts';

export const direction=(line:Line)=>line.side==='support'?1:-1;
export const priceAt=(line:Line,i:number)=>line.a.price+line.slope*(i-line.a.i);
export const wick=(line:Line,r:Row)=>line.side==='support'?r.low:r.high;
export function buildCandidates(previous:Pivot[],b:Pivot,p:Profile){
  const lines:Line[]=[];
  for(const a of previous){
    const span=b.i-a.i;
    if(a.side!==b.side||span<p.minSeparation||span>p.maxAge)continue;
    const slope=(b.price-a.price)/span;
    if(b.side==='support'?slope>0:slope<0)lines.push({a,b,side:b.side,slope});
  }
  return lines;
}
export function validateBoundary(line:Line,r:Row,i:number,p:Profile){
  if(!r.atr)return false;
  const price=priceAt(line,i),sign=direction(line);
  const edge=sign===1?r.bottom:r.top;
  const delta=sign*(edge-price);
  // Cross multiplication avoids rounding a fractional price to a tick at the body.
  if(Math.abs(delta)<1e-10*Math.max(price,edge)){
    const {a,b}=line;
    const exact=new Decimal(edge).minus(a.price).mul(b.i-a.i)
      .minus(new Decimal(b.price).minus(a.price).mul(i-a.i));
    if(exact.mul(sign).isNegative()&&!exact.isZero())return false;
  }else if(delta<0)return false;
  return sign*(wick(line,r)-price)>=-p.pierce*r.atr-Number.EPSILON*price*4;
}

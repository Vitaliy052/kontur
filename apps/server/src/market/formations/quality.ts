import type {Line,Profile} from '../../../../../packages/contracts/src/formations.ts';
import type {Structure} from './contacts.ts';
import {priceAt} from './geometry.ts';

const clamp=(v:number)=>Math.max(0,Math.min(v,1));
const mean=(a:number[])=>a.reduce((s,v)=>s+v,0)/a.length;
export function quality(line:Line,s:Structure,i:number,atr:number,p:Profile){
  const c=s.contacts;
  const gaps=c.slice(1).map((point,j)=>point.i-c[j].i);
  const deviations:number[]=[];
  for(const [k,a] of c.entries())for(const b of c.slice(k+1)){
    const projected=a.price+(b.price-a.price)*(i-a.i)/(b.i-a.i);
    deviations.push(Math.abs(projected-priceAt(line,i))/atr);
  }
  const speed=Math.abs(line.slope)*10/atr;
  const points={
    clean:25*clamp(1-0.45*s.worst/p.pierce-0.6*s.near),
    waves:20*mean(s.waves.map(v=>clamp(v/4))),
    precision:15*(1-mean(c.map(t=>clamp(Math.abs(t.error)/p.miss)))),
    reactions:10*mean(c.map(t=>clamp(t.reaction/2.5))),
    contacts:Math.min(10,4+2*(c.length-2)),
    balance:10*Math.sqrt(Math.min(...gaps)/Math.max(...gaps)),
    stability:5/(1+mean(deviations)),
    incline:5*clamp(Math.min(speed/0.4,2/speed)),
  };
  return {points,score:Math.round(Object.values(points).reduce((a,b)=>a+b,0)),
    compression:s.waves.length>=2&&s.waves.at(-1)!<s.waves.at(-2)!*0.85};
}

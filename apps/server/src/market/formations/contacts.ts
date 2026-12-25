import type {Contact,Line,Pivot,Profile} from '../../../../../packages/contracts/src/formations.ts';
import type {Row} from './pivots.ts';
import {direction,priceAt,validateBoundary,wick} from './geometry.ts';

const anchor=({i,at,confirmed,price,reaction}:Pivot):Contact=>({i,at,confirmed,price,reaction,error:0});
export function collectContacts(rows:Row[],line:Line,p:Profile){
  const {a,b}=line,sign=direction(line);
  const contacts=[anchor(a)],waves:number[]=[];
  let peak=0,outside=0,near=0,worst=0,pending:Contact|undefined;
  for(let i=a.i;i<rows.length;i++){
    const r=rows[i];
    if(!validateBoundary(line,r,i,p))return null;
    const price=priceAt(line,i);
    const error=sign*(wick(line,r)-price)/r.atr;
    const close=sign*(r.close-price)/r.atr;
    worst=Math.max(worst,-error);
    if(error<=p.miss)near++;
    if(i===a.i)continue;
    const last=contacts.at(-1)!;
    const ready=i-last.i>=p.minSeparation&&peak>=p.wave&&outside>=2;
    if(i===b.i){
      if(!ready)return null;
      pending=undefined;
      contacts.push(anchor(b));
      waves.push(peak);
      outside=peak=0;
      continue;
    }
    if(ready&&!pending&&error<=p.miss){
      pending={i,at:r.at,price:wick(line,r),error,reaction:0,confirmed:-1};
    }
    if(pending){
      if(i>pending.i&&close>=p.reaction&&sign*(r.close-pending.price)>=p.reaction*r.atr){
        contacts.push({...pending,confirmed:i,reaction:close});
        waves.push(peak);
        pending=undefined;
        peak=outside=0;
      }else continue;
    }
    if(close>p.miss)outside++;
    peak=Math.max(peak,close);
  }
  const last=contacts.at(-1)!;
  return {contacts,waves,worst,near:near/(rows.length-a.i),pending,peak,
    ready:!!pending||(rows.length-1-last.i>=p.minSeparation&&peak>=p.wave&&outside>=2)};
}
export type Structure=NonNullable<ReturnType<typeof collectContacts>>;

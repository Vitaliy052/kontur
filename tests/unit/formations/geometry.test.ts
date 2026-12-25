import {expect,it} from 'vitest';
import {validateBoundary,buildCandidates} from '../../../apps/server/src/market/formations/geometry.ts';
import {collectContacts} from '../../../apps/server/src/market/formations/contacts.ts';
import {initial,type Pivot} from '../../../packages/contracts/src/formations.ts';
import type {Row} from '../../../apps/server/src/market/formations/pivots.ts';

const support=(i:number):Pivot=>({side:'support',i,price:100+i/10,at:i*60000,confirmed:i+2,knownAt:(i+3)*60000,reaction:2});
const line=buildCandidates([support(0)],support(10),initial)[0];
function row(i:number,d:number,body=d+0.25):Row{
  const p=100+i/10;
  return {at:i*60000,low:p+d,high:p+body+1,bottom:p+body,top:p+body+0.1,close:p+body,atr:1,turnover:10000};
}
it('admits edge contact and small wicks, rejects body penetration even by one tick, mirrors sides',()=>{
  for(const [d,b,ok] of [[-0.2,0,true],[-0.1,-0.00001,false],[-1,-0.5,false],[-0.36,0.2,false],[0,0,true]] as const){
    const r=row(3,d,b);
    expect(validateBoundary(line,r,3,initial)).toBe(ok);
    const mirror={...r,high:200-r.low,low:200-r.high,top:200-r.bottom,bottom:200-r.top};
    const flip=(p:Pivot):Pivot=>({...p,side:'resistance',price:200-p.price});
    const down=buildCandidates([flip(support(0))],flip(support(10)),initial)[0];
    expect(validateBoundary(down,mirror,3,initial)).toBe(ok);
  }
});
it('counts seven candles as one return and requires a separate bounce',()=>{
  const rows=Array.from({length:28},(_,i)=>row(i,i===0||i===10?0:i>=20&&i<27?0.3:2));
  expect(collectContacts(rows.slice(0,27),line,initial)?.contacts).toHaveLength(2);
  expect(collectContacts(rows,line,initial)?.contacts).toHaveLength(3);
  expect(collectContacts(rows.map((r,i)=>i>=20?row(i,0.6):r),line,initial)?.contacts).toHaveLength(2);
  expect(collectContacts(rows.map((r,i)=>i>0&&i<10?row(i,0.2):r),line,initial)).toBeNull();
});
it('counts independent reactions inside the base and merges a pending touch with the next anchor',()=>{
  const rows=Array.from({length:24},(_,i)=>row(i,i===0||i===20?0:i===10||i===19?0.25:2));
  const longer=buildCandidates([support(0)],support(20),initial)[0];
  const s=collectContacts(rows,longer,initial)!;
  expect(s.contacts.map(x=>x.i)).toEqual([0,10,20]);
  expect(s.pending).toBeUndefined();
  expect(s.waves).toHaveLength(2);
});

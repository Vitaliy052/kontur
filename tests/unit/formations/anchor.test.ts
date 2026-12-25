import {expect,it} from 'vitest';
import {strongAnchor} from '../../../apps/server/src/market/formations/anchor.ts';
import {swing,type Pivot} from '../../../packages/contracts/src/formations.ts';
import type {Row} from '../../../apps/server/src/market/formations/pivots.ts';

const row=(close:number):Row=>({low:close-1,high:close+1,at:0,top:close,bottom:close,close,atr:1,turnover:1});
const first:Pivot={i:50,price:100,side:'support',at:50*60000,confirmed:52,knownAt:53*60000,reaction:3};
const check=(rows:Row[],p=first)=>strongAnchor(rows,p,100,swing.anchor);
it('rejects a convenient secondary pivot on both sides, permits a close double bottom or top',()=>{
  for(const sign of [1,-1]){
    const a:Pivot={...first,side:sign===1?'support':'resistance'};
    const rows=Array.from({length:151},()=>row(100+sign*5));
    rows[a.i]=row(100+sign);
    expect(check(rows,a)).toBe(true);
    rows[20]=row(100+sign*0.72);
    expect(check(rows,a)).toBe(true);
    rows[20]=row(100-sign*2);
    expect(check(rows,a)).toBe(false);
    rows[20]=row(100+sign*5);
    rows[13]=row(100-sign*2);
    expect(check(rows,a)).toBe(true);
  }
});
it('requires a distinct swing into and out of the anchor and ignores later bars',()=>{
  const rows=Array.from({length:151},()=>row(101.5));
  rows[50]=row(101);
  expect(check(rows)).toBe(false);
  rows[55]=row(106);
  expect(check(rows)).toBe(false);
  rows[40]=row(106);
  expect(check(rows)).toBe(true);
  expect(check([...rows,row(80)])).toBe(true);
  expect(check(rows,{...first,i:10})).toBe(false);
});

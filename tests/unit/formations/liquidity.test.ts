import {expect,it} from 'vitest';
import {liquidMinutes} from '../../../apps/server/src/market/formations/liquidity.ts';
import {bar} from './fixture.ts';

const market=Array.from({length:30},(_,i)=>bar(i,100+i*.02,100.1+i*.02,100.2+i*.02,100.05+i*.02));
it('requires continuous trading and a typical minute with activity, not one large print',()=>{
  expect(liquidMinutes(market)).toBe(true);
  expect(liquidMinutes(market.filter((_,i)=>i!==10))).toBe(false);
  expect(liquidMinutes(market.map((b,i)=>({...b,turnover:i===29?'1000000':'100'})))).toBe(false);
  expect(liquidMinutes(market.map((b,i)=>i%5===0?bar(i,110,110.2,110.3,110.1):b))).toBe(false);
  expect(liquidMinutes(market.map((b,i)=>i>25?bar(i,101,101,101):b))).toBe(false);
  expect(liquidMinutes(market.map(b=>({...b,open:b.close})))).toBe(false);
  expect(liquidMinutes(market.map((_,i)=>bar(i,100,100.001,100.002,100)))).toBe(false);
});

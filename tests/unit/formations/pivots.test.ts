import {expect,it} from 'vitest';
import {advancePivots,newSeries} from '../../../apps/server/src/market/formations/pivots.ts';
import {bar} from './fixture.ts';

it('delays a long wick until confirmation and merges larger windows',()=>{
  const s=newSeries();
  const events=Array.from({length:60},(_,i)=>advancePivots(s,bar(i,i===36?70:98,100,102)));
  expect(events.flat().filter(p=>p.side==='support')).toEqual([expect.objectContaining({i:36,price:70,confirmed:38})]);
  expect(s.rows[37].atr).toBe(4);
});
it('keeps the first equal high, ignores flat ranges and resets across gaps',()=>{
  const s=newSeries();
  for(let i=0;i<36;i++)advancePivots(s,bar(i,100,100,100));
  expect(s.rows.at(-1)?.atr).toBe(0);
  for(let i=36;i<80;i++)advancePivots(s,bar(i,99,100,i===70||i===71?110:101));
  expect(s.pivots.map(p=>p.i)).toEqual([70]);
  advancePivots(s,bar(82));
  expect(s.rows).toHaveLength(1);
  expect(s.pivots).toEqual([]);
});

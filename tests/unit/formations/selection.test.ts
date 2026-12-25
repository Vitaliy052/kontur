import {expect,it} from 'vitest';
import {snapshotView,shortlist,alignPair} from '../../../tools/formations/selection.ts';
import {advanceDetector,newDetector} from '../../../apps/server/src/market/formations/detector.ts';
import {initial,type Snapshot} from '../../../packages/contracts/src/formations.ts';
import {bar} from './fixture.ts';
const bars=Array.from({length:120},(_,i)=>{
  const price=100+i*0.1;
  const d=i<40?40-i:Math.min(Math.abs(i-40),Math.abs(i-60),Math.abs(i-78),6);
  return bar(i,price+d,price+d+0.4,price+d+0.8);
});
const state=newDetector('binance:usdt-perp:BTCUSDT',{...initial,minScore:0,minTurnoverDay:0,maxPercent:2});
const shots=bars.flatMap(b=>advanceDetector(state,b));
const formed=shots.find(x=>x.stage==='formed')!;
it('renders closed history only, no grades and no hindsight markers',()=>{
  const view=snapshotView(formed,bars,'A01');
  expect(view.bars.at(-1)?.openAt).toBe(formed.asOf-60000);
  expect(view.bars[0].openAt).toBeLessThan(formed.line.a.at);
  expect(view).not.toHaveProperty('score');
  const approach=shots.find(s=>s.stage==='approach')!;
  expect(snapshotView(approach,bars,'A02').markers).toHaveLength(2);
  const illegal:Snapshot={...formed,asOf:formed.contacts[2].at};
  expect(()=>snapshotView(illegal,bars,'X')).toThrow();
});
it('avoids duplicate contracts within a batch, including other stages of the same line',()=>{
  const copies=[...shots,...shots];
  const a=shortlist(copies,1);
  expect(a).toHaveLength(1);
  expect(shortlist(copies.reverse(),1)).toEqual(a);
});
it('compares anchors at one cutoff using the same price and time window',()=>{
  const left=snapshotView(formed,bars,'L');
  const right={...left,label:'R',bars:left.bars.slice(3)};
  const pair=alignPair(left,right);
  expect(pair[1].bars).toEqual(left.bars);
  expect(right.bars).toHaveLength(left.bars.length-3);
  expect(()=>alignPair(left,{...right,asOf:left.asOf+60000})).toThrow();
});

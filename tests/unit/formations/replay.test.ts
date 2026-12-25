import {expect,it} from 'vitest';
import {advanceDetector,newDetector} from '../../../apps/server/src/market/formations/detector.ts';
import {initial,type Snapshot} from '../../../packages/contracts/src/formations.ts';
import {bar} from './fixture.ts';

const profile={...initial,minScore:0,minTurnoverDay:0,minTurnover15:0,maxPercent:2};
const data=Array.from({length:101},(_,i)=>{
  const price=100+i*0.1;
  const d=i<40?40-i:Math.min(Math.abs(i-40),Math.abs(i-60),Math.abs(i-78),6);
  return bar(i,price+d,price+d+0.4,price+d+0.8);
});
function replay(rows:typeof data){
  const s=newDetector('binance:usdt-perp:BTCUSDT',profile);
  const out:Snapshot[]=[];
  for(const r of rows)out.push(...advanceDetector(s,r));
  return out.filter(x=>x.line.a.i===40&&x.line.b.i===60);
}
it('detects return before contact, waits for reaction, stays invariant under future data',()=>{
  const results=replay(data);
  expect(results.map(x=>x.stage)).toEqual(['approach','formed']);
  expect(results[0].asOf).toBe(78*60000);
  expect(results[1].asOf).toBe(80*60000);
  expect(results[0].id).toBe(results[1].id);
  expect(results[1].compression).toBe(false);
  for(const n of [61,75,78,79,80,96])expect(replay(data.slice(0,n))).toEqual(results.filter(x=>x.asOf<=n*60000));
});
it('does not promote a broken or stale approach or duplicate a continuous episode',()=>{
  const broken=[...data];
  broken[79]=bar(79,106,107,108);
  expect(replay(broken).map(x=>x.stage)).toEqual(['approach']);
  expect(replay(data.slice(0,70))).toEqual([]);
  const stale=data.map((r,i)=>i<70?r:bar(i,106+i*0.1,107+i*0.1,108+i*0.1));
  expect(replay(stale)).toEqual([]);
  expect(replay(data.slice(0,78).concat(data.slice(79)))).toHaveLength(1);
});

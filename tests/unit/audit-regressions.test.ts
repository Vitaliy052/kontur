import {expect,it} from 'vitest';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {createPump,trackPump} from '../../apps/server/src/rules/pump.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {history,only,trade,epoch,instrument} from '../../tools/replay/scaling-fixtures.ts';

it('tracks successive pump trades sharing a millisecond without accepting older trades',()=>{
  const opened=createPump('id',instrument,epoch,'100','130',profile.pump);
  const peak=trackPump(opened,'150',epoch);
  expect(peak.peak).toBe('150');
  expect(trackPump(peak,'200',epoch-1)).toEqual(peak);
  expect(trackPump(peak,'135',epoch)).toMatchObject({peak:'150',closedAt:epoch,reason:'pullback'});
});

it('recalculates the volume baseline after a late correction to a preceding closed candle',async()=>{
  const signals:unknown[]=[];
  const store={saveBars:async()=>{},commit:async(candidate:unknown)=>{signals.push(candidate);return null;}} as unknown as Store;
  const value=only('volume');Object.assign(value.volume,{bars:2,method:'mean',minimum:'0',multiplier:'2',cooldownSec:0});
  const engine=new Engine(store,{version:1,effectiveAt:epoch,value},{publishBar(){},publishSignal(){},publishStatus(){}});
  engine.seed(instrument,history().slice(-2).map(b=>({...b,turnover:'100'})),epoch);
  try {
    await engine.observe(trade(1000,'100','100','first'));
    await engine.observe(trade(181000,'100','199','next'));
    await engine.observe(trade(2000,'100','100','late'));
    await engine.observe(trade(182000,'100','1','boundary'));
    expect(signals).toEqual([]); // corrected mean=150, threshold=300; current total=200.
  }finally{engine.clearOutput();}
});

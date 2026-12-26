import {expect,it} from 'vitest';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {createPump,trackPump} from '../../apps/server/src/rules/pump.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {scenario,history,only,trade,epoch,instrument} from '../../tools/replay/scaling-fixtures.ts';
import type {Candidate,Signal} from '../../packages/contracts/src/wire.ts';

it('keeps tracking a committed pump across a transient publication failure',async()=>{
  const s=scenario('pump');
  let saved:Signal|undefined,fail=true,commits=0;
  const published:string[]=[],peaks:string[]=[];
  const store={saveBars:async()=>{},savePanels:async()=>{},setActive:async()=>{},
    commit:async(c:Candidate)=>{
      commits++;
      if(saved)return null;
      return saved={...c,id:'pump',seq:1,createdAt:epoch,previousAt:null,count24h:1};
    },pumpCooldown:async()=>0,
    feed:async(after:number)=>{
      if(fail&&saved){fail=false;throw Error('transient feed read');}
      return !after&&saved?[saved]:[];
    },
    savePump:async(p:{peak:string})=>peaks.push(p.peak),
  } as unknown as Store;
  const engine=new Engine(store,{version:1,effectiveAt:epoch,value:s.value},
    {publishBar(){},publishSignal(signal){published.push(signal.id);},publishStatus(){}});
  engine.seed(instrument,history(),epoch);
  try{
    for(const input of s.events)await engine.observe(input);
    await engine.maintenance(epoch+s.offset+5000,true);
    expect(commits).toBe(1);
    expect(peaks).toContain('150');
    expect(published).toEqual(['pump']);
  }finally{engine.clearOutput();}
});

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

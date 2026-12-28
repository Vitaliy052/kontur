import {expect,it} from 'vitest';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {createPump,trackPump} from '../../apps/server/src/rules/pump.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {scenario,history,only,trade,epoch,instrument} from '../../tools/replay/scaling-fixtures.ts';
import type {Candidate,Signal} from '../../packages/contracts/src/wire.ts';

function liveFeed(seq:number,read:(after:number,rows:Signal[])=>Promise<Signal[]>) {
  const s=scenario('volume'),published:number[]=[],rows:Signal[]=[];
  const store={saveBars:async()=>{},savePanels:async()=>{},setActive:async()=>{},
    commit:async(c:Candidate)=>{
      for(let i=1;i<=seq;i++)rows.push({...c,id:String(i),seq:i,createdAt:epoch,previousAt:null,count24h:i});
      return rows.at(-1);
    },feed:(after:number)=>read(after,rows),
  } as unknown as Store;
  const engine=new Engine(store,{version:1,effectiveAt:epoch,value:s.value},
    {publishBar(){},publishSignal(signal){published.push(signal.seq);},publishStatus(){}});
  engine.seed(instrument,history(),epoch);
  const run=async()=>{for(const input of s.events)await engine.observe({...input,receivedMono:performance.now()});};
  return {engine,published,run};
}

it('delivers a live commit while a stale feed read is blocked and ignores its duplicate',async()=>{
  const gate=Promise.withResolvers<void>();
  let reads=0;
  const {engine,published,run}=liveFeed(1,async(after,rows)=>{
    reads++;
    await gate.promise;
    return rows.filter(s=>s.seq>after);
  });
  const pending=engine.maintenance(epoch,true);
  try {
    await new Promise(resolve=>setImmediate(resolve));
    expect(reads).toBe(1);
    await run();
    expect(published).toEqual([1]);
    gate.resolve();
    await pending;
    expect(published).toEqual([1]);
    expect(reads).toBe(1);
  }finally{gate.resolve();await pending;engine.clearOutput();}
});

it('publishes reversed venue commits without waiting for a blocked feed or duplicating the result',async()=>{
  const gate=Promise.withResolvers<void>(),read=Promise.withResolvers<void>();
  const first=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  const s=scenario('volume'),published:number[]=[],rows:Signal[]=[];
  const other='bybit:usdt-perp:STAGEUSDT';
  const store={saveBars:async()=>{},savePanels:async()=>{},
    commit:async(c:Candidate)=>{
      const seq=rows.length+1;
      const signal={...c,id:String(seq),seq,createdAt:epoch,previousAt:null,count24h:1};
      rows.push(signal);
      if(seq===1){started.resolve();await first.promise;}
      return signal;
    },
    feed:async(after:number)=>{
      read.resolve();await gate.promise;
      return rows.filter(s=>s.seq>after);
    },
  } as unknown as Store;
  const engine=new Engine(store,{version:1,effectiveAt:epoch,value:s.value},
    {publishBar(){},publishSignal(signal){published.push(signal.seq);},publishStatus(){}});
  const run=async(id:string)=>{
    engine.seed(id,history(),epoch);
    for(const input of s.events)await engine.observe({...input,instrumentId:id,receivedMono:performance.now()});
  };
  const pending=run(instrument);
  try{
    await started.promise;
    await run(other);
    await read.promise;
    expect(published).toEqual([]);
    first.resolve();
    await pending;
    expect(published).toEqual([1,2]);
    gate.resolve();
    await engine.drainWrites();
    expect(published).toEqual([1,2]);
  }finally{first.resolve();gate.resolve();await pending;await engine.drainWrites();engine.clearOutput();}
});

it('catches up in order when the second commit returns first',async()=>{
  const gate=Promise.withResolvers<void>();
  const {engine,published,run}=liveFeed(2,async(after,rows)=>{
    await gate.promise;
    return rows.filter(s=>s.seq>after);
  });
  try {
    await run();
    expect(published).toEqual([]);
    gate.resolve();
    await engine.drainWrites();
    await engine.maintenance(epoch+5000,true);
    expect(published).toEqual([1,2]);
  }finally{gate.resolve();engine.clearOutput();}
});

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

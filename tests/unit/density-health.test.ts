import {it,expect,vi} from 'vitest';
import {binanceTrade} from '../../apps/server/src/exchanges/binance/normalize.ts';
import {MarketMetrics} from '../../apps/server/src/ops/metrics.ts';
import {DensityService} from '../../apps/server/src/market/density/service.ts';
import {densityDefaults} from '../../packages/contracts/src/density.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Instrument} from '../../packages/contracts/src/market.ts';

it('distinguishes warm-up, no matches and sustained zero coverage even with fresh worker reports',()=>{
  const service=new DensityService({rest:'http://localhost',url:'ws://localhost',native:async()=>[],minutes:()=>[]});
  vi.spyOn(service as unknown as {launch():void},'launch').mockImplementation(()=>{});
  const {incoming}=service as unknown as {incoming:{ready:string[];asOf:number}};
  const settings={...profile,density:{...densityDefaults,minuteTrades:1,minuteTurnover:0}};
  const now=100000,symbol='AAAUSDT',id='binance:usdt-perp:'+symbol;
  const trade=(T:number)=>service.observe(binanceTrade(JSON.stringify({e:'aggTrade',s:symbol,p:'100',q:'100',a:T,T,m:false}),T)!);
  try{
    service.tick(settings,now);
    expect(service.diagnostic(now).status).toBe('warming');
    service.catalogue([{symbol,id,turnover24h:'10000000'} as Instrument],now);
    trade(now-60000);trade(now-1000);
    service.tick({...settings,density:{...settings.density,minuteTrades:1000}},now);
    expect(service.diagnostic(now).status).toBe('empty');
    service.tick(settings,now);
    expect(service.diagnostic(now+59999).status).toBe('reconnecting');
    trade(now+59000);
    incoming.asOf=now+60000;
    service.tick(settings,now+60000);
    expect(service.diagnostic(now+60000)).toMatchObject({status:'stalled',reportAt:now+60000});
    incoming.ready=[symbol];
    service.tick(settings,now+61000);
    expect(service.diagnostic(now+61000)).toMatchObject({status:'live',waitingMs:0});
    expect(service.diagnostic(now+122000).status).toBe('stalled');
    service.tick({...settings,density:{...settings.density,enabled:false}},now+122000);
    expect(service.diagnostic(now+222000).status).toBe('off');
  }finally{service.close();}
});

it('rechecks empty slots when all tapes were already mature at first selection',()=>{
  const service=new DensityService({rest:'http://localhost',url:'ws://localhost',native:async()=>[],minutes:()=>[]});
  vi.spyOn(service as unknown as {launch():void},'launch').mockImplementation(()=>{});
  const settings={...profile,density:{...densityDefaults,limit:2,minuteTrades:2,minuteTurnover:0,rotationSec:3600}};
  const symbols=['AAAUSDT','BBBUSDT'];
  const trade=(s:string,T:number)=>service.observe(binanceTrade(JSON.stringify({e:'aggTrade',s,p:'100',q:'100',a:T,T,m:false}),T)!);
  service.catalogue(symbols.map(symbol=>({symbol,id:'binance:usdt-perp:'+symbol,turnover24h:'10000000'} as Instrument)),100000);
  try{
    for(const s of symbols){trade(s,10000);trade(s,98000);}
    trade(symbols[0],99000);
    service.tick(settings,100000);
    expect(service.list(100000).selected).toEqual(['AAAUSDT']);
    trade(symbols[1],105000);
    service.tick(settings,110000);
    expect(service.list(110000).selected).toEqual(symbols);
  }finally{service.close();}
});

it('fills free slots as soon as the next tapes mature, then respects the rotation period',()=>{
  const service=new DensityService({rest:'http://localhost',url:'ws://localhost',native:async()=>[],minutes:()=>[]});
  vi.spyOn(service as unknown as {launch():void},'launch').mockImplementation(()=>{});
  const settings={...profile,density:{...densityDefaults,limit:2,minuteTrades:1,minuteTurnover:0,rotationSec:60}};
  const symbols=['AAAUSDT','BBBUSDT','CCCUSDT'];
  const now=100000;
  const trade=(s:string,T:number)=>service.observe(binanceTrade(JSON.stringify({e:'aggTrade',s,p:'100',q:'100',a:T,T,m:false}),T)!);
  service.catalogue(symbols.map(symbol=>({symbol,id:'binance:usdt-perp:'+symbol,turnover24h:'10000000'} as Instrument)),now);
  try{
    symbols.forEach((s,i)=>{trade(s,now-60000+i*9000);trade(s,now-2000);});
    service.tick(settings,now);
    expect(service.list(now).selected).toEqual(['AAAUSDT']);
    service.tick(settings,now+10000);
    expect(service.list(now+10000).selected).toEqual(['AAAUSDT','BBBUSDT']);
    service.tick(settings,now+20000);
    expect(service.list(now+20000).checked).toBe(2);
  }finally{service.close();}
});

it('preserves spare depth during trade recovery without counting paused books or replaying fills',()=>{
  const service=new DensityService({rest:'http://localhost',url:'ws://localhost',native:async()=>[],minutes:()=>[]});
  const settings={...profile,density:{...densityDefaults,limit:1,minuteTrades:1,minuteTurnover:0,rotationSec:60}};
  const symbol='AAAUSDT',id='binance:usdt-perp:'+symbol,now=100000;
  const trade=(T:number)=>service.observe(binanceTrade(JSON.stringify({e:'aggTrade',s:symbol,p:'100',q:'100',a:T,T,m:false}),T)!);
  const postMessage=vi.fn();
  const internal=service as unknown as {worker:unknown;incoming:{ready:string[];asOf:number}};
  internal.worker={postMessage,terminate:vi.fn()};
  service.catalogue([{symbol,id,turnover24h:'10000000',tickSize:'0.01'} as Instrument],now);
  const targets=()=>postMessage.mock.calls.at(-1)![0].targets;
  try{
    trade(now-60000);trade(now-1000);
    service.tick(settings,now);
    internal.incoming.ready=[symbol];internal.incoming.asOf=now;
    expect(service.list(now).ready).toEqual([symbol]);
    trade(now+100);
    service.tick(settings,now+1000);
    expect(targets()[0].flow.fills).toHaveLength(1);
    service.reset(id);
    service.tick(settings,now+2000);
    expect(service.list(now+2000)).toMatchObject({ready:[],selected:[],levels:[]});
    expect(targets()).toMatchObject([{symbol,paused:true,flow:{fills:[]}}]);
    trade(now+3000);trade(now+62000);
    service.tick(settings,now+64000);
    expect(service.list(now+64000).selected).toEqual([symbol]);
    expect(targets()[0].paused).toBeUndefined();
    service.reset(id);
    service.tick(settings,now+155000);
    expect(targets()).toEqual([]);
  }finally{service.close();}
});

it('resumes a fresh tape in a free slot without extending the original grace deadline',()=>{
  const service=new DensityService({rest:'http://localhost',url:'ws://localhost',native:async()=>[],minutes:()=>[]});
  vi.spyOn(service as unknown as {launch():void},'launch').mockImplementation(()=>{});
  const settings={...profile,density:{...densityDefaults,limit:1,minuteTrades:3,minuteTurnover:0,rotationSec:60,graceMin:2}};
  const symbol='AAAUSDT',id='binance:usdt-perp:'+symbol,now=100000;
  const trade=(T:number)=>service.observe(binanceTrade(JSON.stringify({e:'aggTrade',s:symbol,p:'100',q:'100',a:T,T,m:false}),T)!);
  service.catalogue([{symbol,id,turnover24h:'10000000'} as Instrument],now);
  try{
    [60000,28000,27000,26000].forEach(age=>trade(now-age));
    service.tick(settings,now);
    expect(service.list(now).selected).toEqual([symbol]);
    service.tick(settings,now+6000);
    expect(service.list(now+6000).selected).toEqual([]);
    trade(now+44000);
    service.tick(settings,now+45000);
    expect(service.list(now+45000)).toMatchObject({ranked:0,selected:[symbol]});
    trade(now+125000);
    service.tick(settings,now+126000);
    expect(service.list(now+126000).selected).toEqual([]);
  }finally{service.close();}
});

it('bounds live trade timing by venue and keeps it separate from signal delivery',()=>{
 const m=new MarketMetrics();
 expect(m.snapshot().binance.tradeSample).toBeUndefined();
 m.sampleTrades(true);
 const start=performance.now();
 m.trade('binance',300,start);
 m.trade('binance',600,start+1);
 m.trade('bybit',400,start);
 expect(m.snapshot().binance).toMatchObject({signals:0,tradeSample:{count:1,exchangeToServerMs:{p50:300}}});
 expect(m.snapshot().bybit.tradeSample?.exchangeToServerMs.p50).toBe(400);
 m.sampleTrades(false);
 expect(m.snapshot().binance.tradeSample).toBeUndefined();
});

it('does not hide queued work when a different channel drains',()=>{
 const m=new MarketMetrics(), a={}, b={};
 m.queue('binance',100,5000,a);m.queue('binance',25,20,b);
 m.queue('binance',0,0,b);
 const {queue}=m.snapshot().binance;
 expect(queue.depth).toBe(100);expect(queue.peak).toBe(125);expect(queue.ageMs).toBeGreaterThanOrEqual(5000);
 m.queue('binance',0,0,a);
 expect(m.snapshot().binance.queue).toMatchObject({depth:0,ageMs:0});
});

it('does not let a broken candle history starve the rest of the universe',async()=>{
 const reads:string[]=[];
 const service=new DensityService({rest:'http://localhost',url:'ws://localhost',native:async id=>{reads.push(id);throw Error('offline');}});
 const items=['AAAUSDT','BBBUSDT','CCCUSDT'].map(symbol=>({symbol,id:'binance:usdt-perp:'+symbol,turnover24h:'50000000'} as Instrument));
 const now=Date.now();service.catalogue(items,now);
 try{
  for(let i=0;i<5;i++){
   service.tick({...profile,exchanges:['binance'],density:densityDefaults},now+i*1000);
   await new Promise(resolve=>setImmediate(resolve));
  }
  expect(reads).toEqual(items.map(i=>i.id));
 }finally{service.close();}
});

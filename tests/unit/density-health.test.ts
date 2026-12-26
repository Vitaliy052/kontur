import {it,expect} from 'vitest';
import {MarketMetrics} from '../../apps/server/src/ops/metrics.ts';
import {DensityService} from '../../apps/server/src/market/density/service.ts';
import {densityDefaults} from '../../packages/contracts/src/density.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Instrument} from '../../packages/contracts/src/market.ts';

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

import {afterAll,beforeAll,expect,it} from 'vitest';
import type {Pool} from 'pg';
import {randomBytes} from 'node:crypto';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {defaultBtcGuard} from '../../packages/contracts/src/btc-guard.ts';
import {epoch,history,only,trade} from '../../tools/replay/scaling-fixtures.ts';
let pool:Pool;
beforeAll(async()=>{({pool}=await testDatabase('btc_guard_restart'));});
afterAll(async()=>await pool.end());
it('persists suppression of an active price episode and does not enqueue it after settings disable or engine restart',async()=>{
  const store=new Store(pool),id='binance:usdt-perp:GUARD'+randomBytes(5).toString('hex').toUpperCase()+'USDT';
  const version=await store.currentSettings(),value=only('price_fast');value.btcGuard={...defaultBtcGuard};
  const make=()=>new Engine(store,{...version,value},{publishBar(){},publishSignal(){},publishStatus(){}});
  const engine=make();
  const event=(t:number,p:string)=>({...trade(t,p),instrumentId:id});
  engine.seed(id,history(),epoch);
  try {
    await engine.observe(event(0,'100'));
    for(let t=0;t<=60_000;t+=1000) await engine.observe({...trade(t,t===60_000?'101':'100'),instrumentId:'binance:usdt-perp:BTCUSDT'});
    await engine.observe(event(60_000,'103'));
    expect(await store.activeRules(id)).toContain('price_fast');
    expect(await pool.query('SELECT 1 FROM signals WHERE instrument_id=$1',[id]).then(r=>r.rowCount)).toBe(0);
    // Saving only guard configuration must retain the consumed rule episode.
    const change=await engine.saveSettings(version.version,{...value,btcGuard:{...defaultBtcGuard,enabled:false}});
    expect(change?.value.btcGuard?.enabled).toBe(false);
    await engine.observe(event(120_000,'106.09'));
    const restarted=new Engine(store,await store.currentSettings(),{publishBar(){},publishSignal(){},publishStatus(){}});
    try {
      await restarted.seedLive(id,history(epoch+120_000),epoch+120_000);
      await restarted.observe(event(120_000,'106.09'));
      await restarted.observe(event(180_000,'109.2727'));
      expect(await pool.query('SELECT 1 FROM signals WHERE instrument_id=$1',[id]).then(r=>r.rowCount)).toBe(0);
    } finally {restarted.clearOutput();}
  }finally{engine.clearOutput();}
});

import {expect,it} from 'vitest';
import type {PoolClient} from 'pg';
import {databasePools} from '../../apps/server/src/storage/pools.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {epoch,history,scenario,trade} from '../../tools/replay/scaling-fixtures.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {PriceAlertService} from '../../apps/server/src/price-alerts/service.ts';

it('persists signals and crossings while every general connection is occupied',async()=>{
  const {pool:admin,schema}=await testDatabase('pool_pressure');
  const url=new URL(process.env.TEST_DATABASE_URL!);
  url.searchParams.set('options','-c search_path='+schema);
  const pools=databasePools(url.href),pool=pools.general;
  const store=new Store(pool,pools.writers);
  const events:string[]=[],signals:number[]=[],held:PoolClient[]=[];
  const id='binance:usdt-perp:POOLUSDT';
  const engine=new Engine(store,{version:1,effectiveAt:epoch,value:scenario('volume').value},
    {publishBar(){},publishSignal(s){signals.push(s.seq);},publishStatus(){}});
  const alerts=new PriceAlertService(pool,{event:e=>events.push(e.level)},undefined,undefined,store.crossingPool);
  try{
    expect(pools.all.reduce((sum,p)=>sum+p.options.max,0)).toBe(12);
    await alerts.create({instrumentId:id,price:'101'});
    await alerts.observe({...trade(0,'99'),instrumentId:id});
    engine.seed(id,history(),epoch);
    for(let i=0;i<pool.options.max;i++)held.push(await pool.connect());
    const results=await Promise.allSettled([
      alerts.observe({...trade(1,'102'),instrumentId:id}),
      (async()=>{for(const event of scenario('volume').events)
        await engine.observe({...event,instrumentId:id,receivedMono:performance.now()});})(),
    ]);
    expect(results.map(r=>r.status)).toEqual(['fulfilled','fulfilled']);
    expect(events).toEqual(['101']);
    expect(signals).toEqual([1]);
    // Even saturating Binance's writers must leave Bybit able to commit.
    for(let i=0;i<pools.writers.binance.options.max;i++)held.push(await pools.writers.binance.connect());
    const other='bybit:usdt-perp:POOLUSDT';
    engine.seed(other,history(),epoch);
    await store.setActive(other,'price_fast',false);
    for(const event of scenario('volume').events)
      await engine.observe({...event,instrumentId:other,receivedMono:performance.now()});
    expect(await store.pumpCooldown(other)).toBe(0);
    expect(signals).toEqual([1,2]);
    expect((await admin.query('SELECT count(*)::int AS n FROM signals')).rows[0].n).toBe(2);
    expect((await admin.query('SELECT count(*)::int AS n FROM price_alert_events')).rows[0].n).toBe(1);
  } finally{
    for(const client of held)client.release();
    await engine.drainWrites();
    engine.clearOutput();
    await Promise.all([pools.close(),admin.end()]);
  }
},20000);

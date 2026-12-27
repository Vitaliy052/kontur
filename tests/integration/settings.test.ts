import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {epoch,history,trade} from '../../tools/replay/scaling-fixtures.ts';
import {Pool} from 'pg';
import Fastify from 'fastify';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {migrate} from '../../apps/server/src/storage/migrate.ts';
import {registerOwnerRoutes} from '../../apps/server/src/api/owner.ts';
import {eligible} from '../../apps/server/src/market/universe.ts';
import type {Instrument} from '../../packages/contracts/src/market.ts';

const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL});
beforeAll(async()=>{if(!process.env.TEST_DATABASE_URL) throw Error('Set TEST_DATABASE_URL');await migrate(pool);});
afterAll(async()=>await pool.end());
it('returns 409 for a competing versioned save and keeps existing work',async()=>{
  const {createApp}=await import('../../apps/server/src/api/app.ts');
  const {hashPassword}=await import('../../apps/server/src/auth/hash.ts');
  const store=new Store(pool);
  const origin='http://127.0.0.1';
  const app=createApp({origin,ownerHash:await hashPassword('settings-owner-test'),secureCookie:false,sessions:store});
  const engine=new Engine(store,await store.currentSettings(),app);
  registerOwnerRoutes(app,store,engine);
  try{
    const login=await app.inject({method:'POST',url:'/api/login',headers:{origin},payload:{password:'settings-owner-test'}});
    const headers={origin,cookie:String(login.headers['set-cookie']).split(';')[0],'x-csrf-token':login.json().csrf};
    const drawing={instrumentId:'bybit:usdt-perp:SOLUSDT',value:{kind:'level',price:'12.34'}};
    const created=await app.inject({method:'POST',url:'/api/drawings',headers,payload:drawing});
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({version:1,value:drawing.value});
    const snapshot=(await app.inject({url:'/api/settings',headers})).json();
    const marketFilters={binance:{turnover24h:'4000000',priceCap:'1',exceptions:[]},
      bybit:{turnover24h:'1000000',priceCap:'1',exceptions:['SOLUSDT']}};
    const save=()=>app.inject({method:'PUT',url:'/api/settings',headers,
      payload:{expectedVersion:snapshot.version,value:{...snapshot.value,marketFilters,
        screenerChartDepth:275,watchlistChartDepth:125}}});
    const responses=await Promise.all([save(),save()]);
    expect(responses.map(r=>r.statusCode).sort()).toEqual([200,409]);
    expect(engine.settings.version).toBe(snapshot.version+1);
    const persisted=(await store.currentSettings()).value;
    expect(persisted.marketFilters).toEqual(marketFilters);
    expect(persisted.screenerChartDepth).toBe(275);
    expect(persisted.watchlistChartDepth).toBe(125);
    const sol:Instrument={id:'binance:usdt-perp:SOLUSDT',exchange:'binance',symbol:'SOLUSDT',base:'SOL',tickSize:'0.01',qtyStep:'1',
      price:'2',turnover24h:'3000000',updatedAt:Date.now()};
    expect(eligible(sol,persisted)).toBe(false);
    expect(eligible({...sol,id:'bybit:usdt-perp:SOLUSDT',exchange:'bybit'},persisted)).toBe(true);
  } finally{await app.close();}
});

it('keeps processing both venues during a blocked settings insert and allows a safe retry',async()=>{
  const {pool}=await testDatabase('settings_lock');
  const store=new Store(pool),version=await store.currentSettings();
  const engine=new Engine(store,version,{publishBar(){},publishSignal(){},publishStatus(){}});
  const app=Fastify();
  registerOwnerRoutes(app,store,engine);
  const lock=await pool.connect();
  const save=()=>app.inject({method:'PUT',url:'/api/settings',payload:{expectedVersion:version.version,
    value:{...version.value,screenerChartDepth:275}}}).then(response=>response);
  try{
    await lock.query('BEGIN');
    await lock.query('LOCK TABLE settings_versions IN SHARE MODE');
    const pending=save();
    const waiting=()=>lock.query(`SELECT 1 FROM pg_locks WHERE relation='settings_versions'::regclass
      AND mode='RowExclusiveLock' AND NOT granted`);
    await vi.waitFor(async()=>expect((await waiting()).rowCount).toBe(1),{timeout:3000});
    await Promise.all(['binance','bybit'].map(exchange=>{
      const instrumentId=exchange+':usdt-perp:WAITUSDT';
      engine.seed(instrumentId,history(),epoch);
      return engine.observe({...trade(100,'100'),instrumentId});
    }));
    expect(engine.lastStreamAt).toEqual({binance:epoch+100,bybit:epoch+100});
    expect((await waiting()).rowCount).toBe(1);
    const response=await pending;
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toContain('Настройки не изменены');
    expect(engine.settings).toEqual(version);
    expect(await store.currentSettings()).toEqual(version);
    await lock.query('ROLLBACK');
    expect((await save()).statusCode).toBe(200);
    expect(engine.settings.version).toBe(version.version+1);
    expect((await store.currentSettings()).value.screenerChartDepth).toBe(275);
  }finally{
    lock.release(true);
    await engine.drainWrites();
    engine.clearOutput();
    await app.close();
    await pool.end();
  }
},10000);

it('rolls back the new version if a detector baseline is locked during the switch',async()=>{
  const {pool}=await testDatabase('baseline_lock');
  const store=new Store(pool),version=await store.currentSettings();
  const lock=await pool.connect();
  const id='binance:usdt-perp:WAITUSDT';
  try {
    await lock.query('BEGIN');
    await lock.query("INSERT INTO detector_state(instrument_id,rule_id,active) VALUES($1,'price_fast',false)",[id]);
    const save=()=>store.updateSettings(version.version,version.value,epoch,[{id,rule:'price_fast',active:true}]);
    await expect(save()).rejects.toMatchObject({code:'55P03'});
    expect(await store.currentSettings()).toEqual(version);
    await lock.query('ROLLBACK');
    expect((await save())?.version).toBe(version.version+1);
    const {rows}=await store.pool.query('SELECT active FROM detector_state WHERE instrument_id=$1',[id]);
    expect(rows).toEqual([{active:true}]);
  }finally{
    lock.release(true);
    await pool.end();
  }
},10000);

it('processes both venues on the previous profile while another transaction holds the settings lock',async()=>{
  const store=new Store(pool),version=await store.currentSettings();
  const engine=new Engine(store,version,{publishBar(){},publishSignal(){},publishStatus(){}});
  const lock=await pool.connect();
  let save:ReturnType<Engine['saveSettings']>|undefined;
  try{
    await lock.query('BEGIN');
    await lock.query('SELECT pg_advisory_xact_lock(38482057)');
    save=engine.saveSettings(version.version,version.value);
    await vi.waitFor(async()=>{
      const waiting=await lock.query(`SELECT 1 FROM pg_locks WHERE locktype='advisory'
        AND objid=38482057 AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`);
      expect(waiting.rows.length).toBeGreaterThan(0);
    });
    const processed=['binance','bybit'].map(exchange=>{
      const instrumentId=exchange+':usdt-perp:WAITUSDT';
      engine.seed(instrumentId,history(),epoch);
      return engine.observe({...trade(100,'100'),instrumentId});
    });
    await vi.waitFor(()=>expect(engine.lastStreamAt).toEqual({binance:epoch+100,bybit:epoch+100}));
    expect(engine.settings.version).toBe(version.version);
    await Promise.all(processed);
  }finally{
    await lock.query('ROLLBACK');
    lock.release();
    await engine.drainWrites();
    engine.clearOutput();
  }
  expect((await save)?.version).toBe(version.version+1);
  expect(engine.settings.version).toBe(version.version+1);
});

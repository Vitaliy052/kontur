import {afterAll,beforeAll,expect,it} from 'vitest';
import {Pool} from 'pg';
import {randomBytes} from 'node:crypto';
import {Store} from '../../apps/server/src/storage/store.ts';
import {migrate} from '../../apps/server/src/storage/migrate.ts';
import type {Candidate} from '../../packages/contracts/src/wire.ts';

const url=process.env.TEST_DATABASE_URL;
const pool=url ? new Pool({connectionString:url}) : null;
const candidate:Candidate={instrumentId:'binance:usdt-perp:BTCUSDT',marketAt:7200010,receivedAt:7200011,
  episodeKey:'7200000',ruleId:'volume',settingsVersion:1,evidence:{turnover:'400000'}};
beforeAll(async()=>{ if(!pool) throw Error('Set TEST_DATABASE_URL to a disposable PostgreSQL database'); await migrate(pool); });
afterAll(async()=>{await pool?.end();});
it('commits one feed event under concurrent replay and keeps exact evidence after a new Store opens',async()=>{
  const store=new Store(pool!);
  const prefix=Date.now();
  const item={...candidate,instrumentId:'binance:usdt-perp:T'+randomBytes(6).toString('hex').toUpperCase()+'USDT',
    episodeKey:String(prefix),marketAt:prefix,receivedAt:prefix};
  const [a,b]=await Promise.all([store.commit(item,[],300),store.commit(item,[],300)]);
  expect(a?.id ?? b?.id).toBeTruthy();
  expect([a,b].filter(Boolean)).toHaveLength(1);
  const events=await new Store(pool!).feed((a??b)!.seq-1,20);
  expect(events.find(x=>x.episodeKey===String(prefix))).toMatchObject({evidence:{turnover:'400000'}});
  expect(await store.commit({...item,episodeKey:String(prefix+1),marketAt:prefix+1},[],300)).toBeNull();
});

it('prunes signals older than 48 hours while preserving the feed cursor and active pump state',async()=>{
  const store=new Store(pool!);
  const now=Date.now(),cutoff=now-48*3600_000;
  const stale=await store.commit({...candidate,instrumentId:'binance:usdt-perp:RETENTIONUSDT',ruleId:'pump',marketAt:cutoff-1},[],0);
  expect(stale).not.toBeNull();
  await pool!.query('INSERT INTO pump_episodes(id,instrument_id,opened_at,value) VALUES($1,$2,$3,$4)',
    [stale!.id,stale!.instrumentId,stale!.marketAt,{id:stale!.id}]);
  const boundary=await store.commit({...candidate,instrumentId:'bybit:usdt-perp:RETENTIONUSDT',marketAt:cutoff},[],0);
  try {
    await store.pruneSignals(now);
    const ids=(await store.feed(stale!.seq-1,200)).map(signal=>signal.id);
    expect(ids).not.toContain(stale!.id);
    expect(ids).toContain(boundary!.id);
    expect(await store.feedCursor()).toBeGreaterThanOrEqual(boundary!.seq);
    expect(await store.openPumps()).toContainEqual({id:stale!.id});
  }finally{await pool!.query('DELETE FROM pump_episodes WHERE id=$1',[stale!.id]);}
});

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

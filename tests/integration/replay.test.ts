import {afterAll,beforeAll,expect,it} from 'vitest';
import {randomBytes} from 'node:crypto';
import {Pool} from 'pg';
import {Store} from '../../apps/server/src/storage/store.ts';
import {migrate} from '../../apps/server/src/storage/migrate.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {runReplay} from '../../tools/replay/run.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';

const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL});
beforeAll(async()=>{if(!process.env.TEST_DATABASE_URL) throw Error('Set TEST_DATABASE_URL');await migrate(pool);});
afterAll(async()=>{await pool.end();});
it('replays virtual market time at different speeds and does not recreate a committed episode after restart',async()=>{
  const store=new Store(pool);
  const startAt=Math.floor(Date.now()/180000)*180000;
  const version=await store.currentSettings();
  const replay=async(symbol:string,speed:number)=>{
    const result:Signal[]=[];
    const engine=new Engine(store,{...version,value:profile},{
      publishBar:()=>{},publishStatus:()=>{},publishSignal:s=>{if(s.instrumentId.endsWith(':'+symbol)) result.push(s);},
    });
    await engine.recover();
    try {
      await runReplay(engine,{symbol,startAt,speed});
      return result.map(({episodeKey,marketAt,evidence})=>({episodeKey,marketAt,evidence}));
    } finally {engine.clearOutput();}
  };
  const prefix='R'+randomBytes(5).toString('hex').toUpperCase();
  const first=await replay(prefix+'AUSDT',100);
  const second=await replay(prefix+'BUSDT',Infinity);
  expect(first).toHaveLength(1);
  expect(second).toEqual(first);
  expect(await replay(prefix+'AUSDT',Infinity)).toEqual([]);
});

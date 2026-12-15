import {afterAll,beforeAll,expect,it} from 'vitest';
import {Pool} from 'pg';
import {randomBytes} from 'node:crypto';
import {migrate} from '../../apps/server/src/storage/migrate.ts';
import {Store} from '../../apps/server/src/storage/store.ts';

const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL});
beforeAll(async()=>{if(!process.env.TEST_DATABASE_URL) throw Error('Set TEST_DATABASE_URL');await migrate(pool);});
afterAll(async()=>{await pool.end();});

it('keeps the latest OI after more than 20000 samples and totals each liquidation minute just once',async()=>{
  const id='binance:usdt-perp:'+randomBytes(5).toString('hex').toUpperCase()+'USDT';
  const from=Date.UTC(2026,10,25);
  const step=86_400_000;
  await pool.query(`INSERT INTO oi_samples(instrument_id,at,value)
    SELECT $1, t, jsonb_build_object('time',t,'base',i::text,'mark',NULL,'markAt',NULL)
    FROM generate_series(1,20002) AS i CROSS JOIN LATERAL (SELECT $2::bigint+i*1000 AS t) point`,[id,from]);
  const store=new Store(pool);
  const restored=await store.loadPanels(id,from,from+7*3600_000);
  expect(restored.oi).toHaveLength(20_000);
  expect(restored.oi.at(-1)?.time).toBe(from+20_002_000);
  expect(restored.oi[0].time).toBeLessThanOrEqual(from+2000);
  expect(restored.oi.every((point,i)=>!i||point.time>restored.oi[i-1].time)).toBe(true);
  const sparse=await store.loadPanels(id,from+1000,from+4000);
  expect(sparse.oi.map(point=>point.time)).toEqual([from+1000,from+2000,from+3000]);
  const one=from+60_000;
  const two=from+120_000;
  const point={time:from+500,base:'2',mark:null,markAt:null};
  await store.savePanels(new Map([[id+'|'+point.time,point]]),new Map([
    [id+'|'+one,{time:one,long:'12.25',short:'0'}],
    [id+'|'+two,{time:two,long:'0',short:'2.50'}],
  ]));
  expect((await store.loadPanels(id,from,from+1000)).oi).toEqual([point]);
  const panels=await store.loadChartPanels(id,from,from+step,step,{
    oi:[{time:from+20_002_000,base:'4',mark:null,markAt:null}],liq:[{time:two,long:'0.75',short:'3.25'}],
  });
  expect(panels.oi).toMatchObject([{time:from+20_002_000,base:'4',
    span:{firstAt:from+500,open:'2',low:'1',high:'20001'}}]);
  expect(panels.liq).toHaveLength(1);
  expect(panels.liq[0]).toMatchObject({time:from,long:'13.00',short:'3.25'});
  const snapshots=await store.loadChartPanels(id,from,from+step,180_000,{oi:[],liq:[]},false);
  expect(snapshots.oi.at(-1)).toMatchObject({time:from+20_002_000,base:'20002',
    span:{firstAt:from+19_980_000,open:'19980',low:'19980',high:'20002'}});
  expect(snapshots.liq.map(point=>point.time)).toEqual([one,two]);
});

import {expect,it} from 'vitest';
import {Store} from '../../apps/server/src/storage/store.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';

it('prunes expired history without losing user work, live state or queued deliveries',async()=>{
  const {pool}=await testDatabase('pruning');
  const store=new Store(pool);
  const day=86400_000, now=100*day;
  try {
    await pool.query(`INSERT INTO bars(instrument_id,open_at,value) VALUES ('a',$1,'{}'),('a',$2,'{}')`,[60*day-1,60*day]);
    for(const table of ['oi_samples','liquidation_buckets']) {
      await pool.query(`INSERT INTO ${table}(instrument_id,at,value) VALUES ('a',$1,'{}'),('a',$2,'{}')`,[86*day-1,86*day]);
    }
    await store.gap('bybit',0,60*day-1,'expired');
    await store.gap('bybit',0,60*day,'boundary');
    await pool.query(`INSERT INTO price_alert_events(id,alert_id,instrument_id,level,price,direction,market_at,created_at,telegram_status)
      SELECT gen_random_uuid(),gen_random_uuid(),'queued','1','2','up',0,t,s FROM
        (VALUES (0,'sent'),(0,'skipped'),(0,'failed'),(0,'pending'),($1::bigint,'sent')) events(t,s)`,[70*day]);
    const keep=['active','recent','drawn','pinned','armed','queued','pump','signal'];
    await pool.query(`INSERT INTO instruments(id,value,status,first_seen,last_seen)
      SELECT id,'{}',CASE WHEN id='active' THEN 'trading' ELSE 'inactive' END,0,
        CASE WHEN id='recent' THEN $2::bigint ELSE 0 END FROM unnest($1::text[]) ids(id)`,[[...keep,'gone'],10*day]);
    await pool.query(`INSERT INTO detector_state(instrument_id,rule_id,last_at)
      SELECT id,'oi',CASE WHEN id='signal' THEN $1::bigint ELSE 0 END FROM instruments`,[now]);
    await pool.query(`INSERT INTO drawings(id,instrument_id,version,value) VALUES (gen_random_uuid(),'drawn',1,'{}');
      UPDATE workspace SET value='{"pins":["pinned"]}';
      INSERT INTO price_alerts(id,instrument_id,price,created_at) VALUES (gen_random_uuid(),'armed','1',0);
      INSERT INTO pump_episodes(id,instrument_id,opened_at,value) VALUES (gen_random_uuid(),'pump',0,'{}')`);
    await store.prune(now,40,14);
    expect((await pool.query('SELECT open_at FROM bars')).rows).toEqual([{open_at:String(60*day)}]);
    for(const table of ['oi_samples','liquidation_buckets']) {
      expect((await pool.query(`SELECT at FROM ${table}`)).rows).toEqual([{at:String(86*day)}]);
    }
    expect((await pool.query('SELECT reason FROM coverage_gaps')).rows).toEqual([{reason:'boundary'}]);
    expect((await pool.query('SELECT telegram_status FROM price_alert_events ORDER BY seq')).rows)
      .toEqual([{telegram_status:'pending'},{telegram_status:'sent'}]);
    expect((await pool.query('SELECT instrument_id FROM drawings')).rows).toEqual([{instrument_id:'drawn'}]);
    for(const query of ['SELECT id FROM instruments','SELECT instrument_id AS id FROM detector_state']) {
      expect((await pool.query(query)).rows.map(r=>r.id).sort()).toEqual(keep.toSorted());
    }
  } finally {await pool.end();}
});

import {readFile} from 'node:fs/promises';
import {expect,it} from 'vitest';
import {migrate} from '../../apps/server/src/storage/migrate.ts';
import {listingExchanges} from '../../apps/server/src/listings/venues.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';

it('retires only the empty chart cache and preserves legacy rows on upgrade and rollback',async()=>{
  const {pool}=await testDatabase('retiredcache');
  const rollback=await readFile(new URL('../../db/migrations/down/015_retire_empty_chart_candles.sql',import.meta.url),'utf8');
  try{
    const table=async()=>(await pool.query("SELECT to_regclass('chart_candles') AS name")).rows[0].name;
    expect(await table()).toBeNull();
    await pool.query(rollback);
    expect(await table()).toBe('chart_candles');
    await pool.query(`INSERT INTO chart_candles VALUES ('test','1m',0,60000,'{"openAt":0,"quality":"complete","final":true}')`);
    await migrate(pool);
    await migrate(pool);
    const check=async()=>expect((await pool.query('SELECT instrument_id FROM chart_candles')).rows).toEqual([{instrument_id:'test'}]);
    await check();
    await pool.query(rollback);
    await check();
  }finally{await pool.end();}
});

it('rolls back 011, upgrades a legacy journal and detects checksum changes and missing files',async()=>{
  const {pool}=await testDatabase('migrations');
  try {
    await pool.query("INSERT INTO listing_sync(exchange,attempted_at,state) VALUES ('gate',0,'available')");
    await pool.query(await readFile(new URL('../../db/migrations/down/011_storage.sql',import.meta.url),'utf8'));
    expect((await pool.query("SELECT to_regclass('listing_venues') AS venues")).rows[0].venues).toBeNull();
    await expect(pool.query("INSERT INTO listing_sync(exchange,attempted_at,state) VALUES ('other',0,'available')"))
      .rejects.toMatchObject({code:'23514'});
    await pool.query('ALTER TABLE schema_migrations DROP COLUMN checksum');
    await migrate(pool);
    await migrate(pool);
    const journal=await pool.query('SELECT name,checksum FROM schema_migrations');
    expect(journal.rows.every(r=>/^[0-9a-f]{64}$/.test(r.checksum))).toBe(true);
    expect((await pool.query('SELECT exchange FROM listing_sync')).rows).toEqual([{exchange:'gate'}]);
    expect((await pool.query('SELECT exchange FROM listing_venues ORDER BY exchange')).rows.map(r=>r.exchange))
      .toEqual([...listingExchanges].sort());
    const indexes=['bars_open_at','oi_samples_at','liquidation_buckets_at','coverage_gaps_end_at','price_alert_events_completed_at'];
    expect((await pool.query('SELECT FROM pg_indexes WHERE schemaname=current_schema() AND indexname=ANY($1)',[indexes])).rowCount)
      .toBe(indexes.length);
    const inserts=[
      "INSERT INTO listing_sync(exchange,attempted_at,state) VALUES ('other',0,'available')",
      "INSERT INTO listing_events(id,exchange,market,symbol,value) VALUES (gen_random_uuid(),'other','spot','TEST','{}')",
      "INSERT INTO listing_announcements(id,exchange,title,url) VALUES ('id','other','Test','url')",
    ];
    for(const sql of inserts) await expect(pool.query(sql)).rejects.toMatchObject({code:'23503'});
    await pool.query("INSERT INTO listing_venues(exchange) VALUES ('other')");
    for(const sql of inserts) await pool.query(sql);
    await pool.query("UPDATE schema_migrations SET checksum='changed' WHERE name='001_initial.sql'");
    await expect(migrate(pool)).rejects.toThrow('001_initial.sql');
    await pool.query("INSERT INTO schema_migrations(name,checksum) VALUES ('999_missing.sql','known')");
    await expect(migrate(pool)).rejects.toThrow('999_missing.sql');
  } finally {await pool.end();}
},20000);

import {expect,it} from 'vitest';
import {mkdir,readdir,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {AlertRecovery} from '../../apps/server/src/price-alerts/recovery.ts';
import {PriceAlertService} from '../../apps/server/src/price-alerts/service.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';
import type {Trade} from '../../packages/contracts/src/market.ts';
const instrumentId='binance:usdt-perp:BTCUSDT';
it('can create and edit alerts while a settings save holds its lock',async()=>{
 const {pool}=await testDatabase('alert_locks');
 const client=await pool.connect();
 const service=new PriceAlertService(pool);
 try {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(38482057)');
  await pool.query("SET lock_timeout='500ms'");
  const alert=await service.create({instrumentId,price:'100'});
  expect(await service.update(alert.id,1,{price:'101'})).toMatchObject({price:'101',version:2});
 } finally {await client.query('ROLLBACK');client.release();await pool.end();}
});
const trade=(price:string,eventAt:number,tradeId=String(eventAt)):Trade=>({kind:'trade',instrumentId,price,eventAt,receivedAt:eventAt,tradeId,source:'aggTrade',quality:'complete',qtyBase:'1',quoteTurnover:price});
it('keeps Bybit crossings moving while a Binance edit and its queued trades wait for a row lock',async()=>{
 const {pool}=await testDatabase('alert_edit_overlap');
 const other='bybit:usdt-perp:ETHUSDT';
 const seen:string[]=[];
 const service=new PriceAlertService(pool,{event:e=>seen.push(e.level)});
 const lock=await pool.connect();
 try{
  const alert=await service.create({instrumentId,price:'100'});
  await service.create({instrumentId:other,price:'200'});
  await service.observe(trade('99',1));
  await service.observe({...trade('198',1),instrumentId:other});
  await lock.query('BEGIN');
  await lock.query('SELECT id FROM price_alerts WHERE id=$1 FOR UPDATE',[alert.id]);
  const edit=service.update(alert.id,1,{price:'105'});
  const queued=[service.observe(trade('106',2)),service.reset([instrumentId]),service.observe(trade('103',3)),
   service.observe(trade('107',4))];
  const crossing=service.observe({...trade('201',5),instrumentId:other});
  await expect.poll(()=>seen.slice(),{timeout:1500}).toEqual(['200']);
  await lock.query('COMMIT');
  await Promise.all([edit,crossing,...queued]);
  await service.drain();
  expect(seen).toEqual(['200','105']);
  expect((await service.snapshot()).events.map(e=>e.marketAt)).toEqual([5,4]);
 }finally{lock.release(true);await service.drain();await pool.end();}
});

it('retains the first baseline and crossing queued behind creation, even across a drain',async()=>{
 const {pool}=await testDatabase('alert_create_queue');
 const service=new PriceAlertService(pool);
 const lock=await pool.connect();
 try{
  await lock.query('BEGIN');
  await lock.query('SELECT pg_advisory_xact_lock(38482059)');
  const created=service.create({instrumentId,price:'100'});
  const baseline=service.observe(trade('99',1));
  const drained=service.drain();
  expect(service.watches(instrumentId)).toBe(true);
  const crossed=service.observe(trade('101',2));
  const snapshot=service.snapshot();
  await lock.query('COMMIT');
  await Promise.all([created,baseline,drained,crossed]);
  expect((await snapshot).events.map(e=>e.marketAt)).toEqual([2]);
  expect(service.watches(instrumentId)).toBe(false);
 }finally{lock.release(true);await service.drain();await pool.end();}
});

it('persists exact one-shot crossings, baselines, gaps, rearm, concurrency and versions',async()=>{
 const {pool}=await testDatabase('price_alerts');
 const events:any[]=[]; const service=new PriceAlertService(pool,{event:e=>events.push(e)});
 try {
 await service.recover();
 const alert=await service.create({instrumentId,price:'100.000000000000000000000001'});
 await service.observe(trade('99',1));
 await service.observe(trade('100.000000000000000000000000',2));
 expect(events).toHaveLength(0);
 await Promise.all([service.observe(trade(alert.price,3)),service.observe(trade(alert.price,3))]);
 expect(events).toHaveLength(1);expect(events[0].direction).toBe('up');
 expect((await service.snapshot()).alerts[0]).toMatchObject({enabled:false,version:2});
 await expect(service.update(alert.id,1,{enabled:true})).rejects.toMatchObject({statusCode:409});
 const rearmed=await service.update(alert.id,2,{enabled:true});
 await service.observe(trade('110',4));service.reset([instrumentId]);
 await service.observe(trade('90',5));expect(events).toHaveLength(1);
 await service.observe(trade('110',4));await service.observe(trade('90',5));
 expect(events).toHaveLength(1);
 await service.observe(trade('110',6));expect(events).toHaveLength(2);
 const current=(await service.snapshot()).alerts[0];
 await service.update(alert.id,current.version,{enabled:true});
 const restarted=new PriceAlertService(pool,{event:e=>events.push(e)});await restarted.recover();
 await restarted.observe(trade('110',7));expect(events).toHaveLength(2);
 await restarted.observe(trade(alert.price,8));expect(events).toHaveLength(3);expect(events[2].direction).toBe('down');
 await expect(restarted.create({instrumentId,price:'1',telegram:true})).rejects.toMatchObject({statusCode:400});
 expect(rearmed.enabled).toBe(true);
 const snapshot=await restarted.snapshot();expect(snapshot.cursor).toBe(3);expect(snapshot.events).toHaveLength(3);
 expect(snapshot.events[0]).not.toHaveProperty('telegram_chat_id');
 await restarted.remove(alert.id,snapshot.alerts[0].version);expect((await restarted.snapshot()).alerts).toHaveLength(0);
 } finally {await pool.end();}
},20000);
it('never replays an evicted duplicate at a busy timestamp and stores no ordinary trades',async()=>{
 const {pool}=await testDatabase('price_dedup');const service=new PriceAlertService(pool);
 try{
 const alert=await service.create({instrumentId,price:'200'});await service.observe(trade('101',1,'original'));
 await service.update(alert.id,1,{price:'100'});
 for(let i=0;i<600;i++)await service.observe(trade('99',1,String(i)));
 await service.observe(trade('101',1,'original'));
 expect((await service.snapshot()).events).toHaveLength(0);
 await service.observe(trade('101',2));expect((await service.snapshot()).events).toHaveLength(1);
 }finally{await pool.end();}
},20000);
it('commits once across service instances and freezes the Telegram destination',async()=>{
 const {pool}=await testDatabase('price_race');let destination='chat-before';const delivered:any[]=[];
 const a=new PriceAlertService(pool,{event:e=>delivered.push(e)},()=>destination);
 const b=new PriceAlertService(pool,{event:e=>delivered.push(e)},()=>destination);
 try{
 const alert=await a.create({instrumentId,price:'100',telegram:true});await b.recover();
 await Promise.all([a.observe(trade('99',1)),b.observe(trade('99',1))]);
 await Promise.all([a.observe(trade('101',2)),b.observe(trade('101',2))]);destination='chat-after';
 expect(delivered).toHaveLength(1);
 const rows=await pool.query('SELECT * FROM price_alert_events');expect(rows.rows).toHaveLength(1);
 expect(rows.rows[0]).toMatchObject({alert_id:alert.id,telegram_chat_id:'chat-before',telegram_status:'pending',telegram_attempts:0});
 expect((await a.snapshot()).alerts[0]).toMatchObject({enabled:false,version:2});
 }finally{await pool.end();}
},20000);
it('retains the original crossing across repeated write failures and recovery without another trade',async()=>{
 const {pool}=await testDatabase('price_atomic');const service=new PriceAlertService(pool);
 try{
 const alert=await service.create({instrumentId,price:'100'});await service.observe(trade('99',1));
 await pool.query(`CREATE FUNCTION reject_alert_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$`);
 await pool.query('CREATE TRIGGER reject_alert_event BEFORE INSERT ON price_alert_events FOR EACH ROW EXECUTE FUNCTION reject_alert_event()');
 await expect(service.observe(trade('101',2))).rejects.toThrow('injected');
 expect((await pool.query('SELECT enabled,version FROM price_alerts WHERE id=$1',[alert.id])).rows[0]).toEqual({enabled:true,version:1});
 expect((await service.snapshot()).events).toHaveLength(0);
 expect(service.pendingCrossings).toBe(1);
 await expect(service.remove(alert.id,1)).rejects.toMatchObject({statusCode:503});
 await expect(service.update(alert.id,1,{price:'102'})).rejects.toMatchObject({statusCode:503});
 await service.observe(trade('99',3));
 await expect(service.retryPending()).rejects.toThrow('injected');
 await pool.query('DROP TRIGGER reject_alert_event ON price_alert_events');
 await Promise.all([service.retryPending(Date.now()+30000),service.retryPending(Date.now()+30000)]);
 expect(service.pendingCrossings).toBe(0);
 await service.observe(trade('102',4));
 expect((await service.snapshot()).events).toMatchObject([{price:'101',direction:'up',marketAt:2}]);
 }finally{await pool.end();}
},20000);
it('journals later crossings on both venues while a previous level is locked, then publishes in order',async()=>{
 const {pool}=await testDatabase('price_parallel_journal');
 const recovery=new AlertRecovery('output/recovery-'+randomUUID());
 const published:string[]=[];
 const service=new PriceAlertService(pool,{event:e=>published.push(e.level)},()=>null,recovery);
 const other='bybit:usdt-perp:ETHUSDT';
 const lock=await pool.connect();
 const writes:Promise<void>[]=[];
 try{
  const first=await service.create({instrumentId,price:'100'});
  const next=await service.create({instrumentId,price:'105'});
  await service.create({instrumentId:other,price:'200'});
  await service.observe(trade('99',1));
  await service.observe({...trade('198',1),instrumentId:other});
  await lock.query('BEGIN');
  await lock.query('SELECT id FROM price_alerts WHERE id=$1 FOR UPDATE',[first.id]);
  writes.push(service.observe(trade('101',2)));
  await expect.poll(()=>recovery.pending()).toHaveLength(1);
  writes.push(service.observe({...trade('201',3),instrumentId:other}),service.observe(trade('106',4)));
  await expect.poll(()=>recovery.pending(),{timeout:2500}).toHaveLength(3);
  expect(service.pendingCrossings).toBe(3);
  expect(published).toEqual([]);
  await service.observe(trade('98',5));
  await expect(service.remove(next.id,next.version)).rejects.toMatchObject({statusCode:503});
  expect(await recovery.pending()).toHaveLength(3);
  await lock.query('COMMIT');
  await service.drain();
  expect(published).toEqual(['100','200','105']);
  expect(service.pendingCrossings).toBe(0);
  expect(await recovery.pending()).toEqual([]);
  expect((await service.snapshot()).events.map(e=>e.marketAt)).toEqual([2,3,4]);
 }finally{
  lock.release(true);
  await Promise.allSettled(writes);
  await pool.end();
 }
},15000);

it('recovers complete interrupted journal writes once and rejects incomplete or mismatched files',async()=>{
 const {pool}=await testDatabase('interrupted_crossing');
 const root='output/price-stage-'+randomUUID();
 await mkdir(root);
 try{
  const alert=await new PriceAlertService(pool).create({instrumentId,price:'100'});
  const eventId=randomUUID();
  const data=JSON.stringify({trade:{instrumentId,price:'102',eventAt:2},up:true,now:3,generation:null,
   levels:[{id:alert.id,version:1,eventId}]});
  const tmp=(id:string)=>id+'.json.'+randomUUID()+'.tmp';
  const broken=tmp(eventId),wrong=tmp(randomUUID());
  await writeFile(root+'/'+broken,data.slice(0,-1));
  await writeFile(root+'/'+wrong,data);
  for(let i=0;i<2;i++)await writeFile(root+'/'+tmp(eventId),data);
  const seen:string[]=[];
  const restart=()=>new PriceAlertService(pool,{event:e=>seen.push(e.id)},()=>null,new AlertRecovery(root)).recover();
  await restart();
  await restart();
  expect(seen).toEqual([eventId]);
  expect((await pool.query('SELECT id FROM price_alert_events')).rows).toEqual([{id:eventId}]);
  expect((await readdir(root)).sort()).toEqual([broken,wrong].sort());
 }finally{await pool.end();}
});

it('journals only actual crossings before a blocked UPDATE and never erases a simultaneous receipt',async()=>{
 const {pool}=await testDatabase('price_journal');
 const root='output/journal-'+randomUUID(),recovery=new AlertRecovery(root);
 const service=new PriceAlertService(pool,{},()=>null,recovery);
 const lock=await pool.connect();
 let work:Promise<void>|undefined;
 try{
  const alert=await service.create({instrumentId,price:'100'});
  await service.observe(trade('99',1));
  expect(await recovery.pending()).toEqual([]);
  await lock.query('BEGIN');
  await lock.query('SELECT id FROM price_alerts WHERE id=$1 FOR UPDATE',[alert.id]);
  work=service.observe(trade('101',2));
  await expect.poll(()=>recovery.pending()).toMatchObject([{trade:{price:'101',eventAt:2}}]);
  const [record]=await recovery.pending();
  if(!('levels' in record))throw Error('Missing crossing');
  const id=record.levels[0].eventId;
  expect((await lock.query('SELECT count(*)::int AS n FROM price_alert_events')).rows[0].n).toBe(0);
  await recovery.save(id,{id,at:3});
  expect(await recovery.pending()).toHaveLength(2);
  await lock.query('COMMIT');
  await work;
  expect(await recovery.pending()).toEqual([{id,at:3}]);
  await recovery.remove(id,true);
  expect((await service.snapshot()).events).toMatchObject([{id,price:'101'}]);
  await writeFile(root+'/'+id+'.json',JSON.stringify({id,at:4}));
  expect(await recovery.pending()).toEqual([{id,at:4,legacy:true}]);
  await recovery.remove(id);
 }finally{await lock.query('ROLLBACK');lock.release();await work;await pool.end();}
});

it('recovers failed crossings after restart without leaking a chat or reviving an old binding',async()=>{
 const {pool}=await testDatabase('price_restart');
 const recovery=new AlertRecovery('output/recovery-'+randomUUID());
 const binding={chatId:'test-private-chat',generation:1};
 const service=new PriceAlertService(pool,{},()=>binding,recovery);
 try{
  for(const price of ['100','101'])await service.create({instrumentId,price,telegram:true});
  await service.observe(trade('99',1));
  await pool.query(`CREATE FUNCTION reject_alert_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$`);
  await pool.query('CREATE TRIGGER reject_alert_event BEFORE INSERT ON price_alert_events FOR EACH ROW EXECUTE FUNCTION reject_alert_event()');
  await expect(service.observe(trade('102',2))).rejects.toThrow('injected');
  const pending=await recovery.pending();
  expect(pending).toHaveLength(1);
  expect(JSON.stringify(pending)).not.toContain(binding.chatId);
  const restarted=new PriceAlertService(pool,{},()=>({chatId:'new',generation:2}),recovery);
  await restarted.recover();
  expect(restarted.pendingCrossings).toBe(2);
  await pool.query('DROP TRIGGER reject_alert_event ON price_alert_events');
  await restarted.retryPending();
  expect(await recovery.pending()).toEqual([]);
  const rows=(await pool.query('SELECT price,telegram_status FROM price_alert_events')).rows;
  expect(rows).toEqual(Array(2).fill({price:'102',telegram_status:'skipped'}));
  const record=pending[0];
  if(!('levels' in record))throw Error('Missing crossing');
  await recovery.save(record.levels[0].eventId,record);
  await new PriceAlertService(pool,{},()=>binding,recovery).recover();
  expect(await recovery.pending()).toEqual([]);
  expect((await restarted.snapshot()).events).toHaveLength(2);
 }finally{await pool.end();}
},20000);
it('retries a missing journal and finishes other pending writes even when one level still fails at shutdown',async()=>{
 const {pool}=await testDatabase('price_drain');
 const recovery=new AlertRecovery('output/recovery-'+randomUUID());
 const save=recovery.save.bind(recovery);
 let diskReady=false;
 recovery.save=(key,record)=>diskReady?save(key,record):Promise.resolve(false);
 const service=new PriceAlertService(pool,{},()=>null,recovery);
 try{
  await service.create({instrumentId,price:'100'});
  await service.create({instrumentId,price:'105'});
  await service.observe(trade('99',1));
  await pool.query("ALTER TABLE price_alert_events ADD CONSTRAINT unavailable CHECK (level='0')");
  await expect(service.observe(trade('102',2))).rejects.toMatchObject({code:'23514'});
  await expect(service.observe(trade('106',3))).rejects.toMatchObject({code:'23514'});
  expect(service.pendingCrossings).toBe(2);
  expect(await recovery.pending()).toEqual([]);
  diskReady=true;
  await pool.query("ALTER TABLE price_alert_events DROP CONSTRAINT unavailable, ADD CONSTRAINT locked CHECK (level<>'100')");
  await expect(service.drain()).rejects.toMatchObject({code:'23514'});
  expect(await recovery.pending()).toMatchObject([{trade:{price:'102',eventAt:2}}]);
  expect((await service.snapshot()).events.map(e=>e.level)).toEqual(['105']);
  await pool.query('ALTER TABLE price_alert_events DROP CONSTRAINT locked');
  await service.drain();
  expect(service.pendingCrossings).toBe(0);
  expect(await recovery.pending()).toEqual([]);
  expect((await service.snapshot()).events.map(e=>e.level)).toEqual(['105','100']);
 }finally{await pool.end();}
},15000);

it('retries all levels crossed by one trade without committing a partial batch',async()=>{
 const {pool}=await testDatabase('price_batch');
 const delivered:string[]=[];
 const service=new PriceAlertService(pool,{event:e=>delivered.push(e.level)});
 try {
  for(const price of ['100','101','102'])await service.create({instrumentId,price});
  await service.observe(trade('99',1));
  await pool.query(`CREATE SEQUENCE attempts;
   CREATE FUNCTION fail_once() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.level='101' THEN
     IF nextval('attempts')=1 THEN RAISE EXCEPTION 'transient failure'; END IF;
     IF EXISTS(SELECT FROM price_alert_events WHERE level='100' AND xmin::text<>pg_current_xact_id()::text)
       THEN RAISE EXCEPTION 'partial commit'; END IF;
    END IF;
    RETURN NEW;
   END $$;
   CREATE TRIGGER fail_once BEFORE INSERT ON price_alert_events FOR EACH ROW EXECUTE FUNCTION fail_once()`);
  await service.observe(trade('103',2));
  await service.observe(trade('104',3));
  expect(delivered).toEqual(['100','101','102']);
  const snapshot=await service.snapshot();
  expect(snapshot.events.map(e=>e.level)).toEqual(delivered);
  expect(snapshot.alerts.every(a=>!a.enabled&&a.version===2)).toBe(true);
 }finally{await pool.end();}
});
it('reconciles an unknown commit outcome without sending or storing duplicate crossings',async()=>{
 const {pool}=await testDatabase('price_uncertain');
 const delivered:string[]=[];
 let injected=false,discarded=0;
 const service=new PriceAlertService({
  connect:async()=>{
   const client=await pool.connect();
   return {release:(discard:boolean)=>{if(discard)discarded++;client.release(discard);},query:async(sql:string,args?:unknown[])=>{
    if(injected&&sql==='ROLLBACK')throw Error('connection lost');
    const result=await client.query(sql,args);
    if(!injected&&sql==='COMMIT'){injected=true;throw Error('lost acknowledgement');}
    return result;
   }};
  },
  query:pool.query.bind(pool),
 } as unknown as typeof pool,{event:e=>delivered.push(e.id)});
 try{
  const writer=new PriceAlertService(pool);
  for(const price of ['100','101'])await writer.create({instrumentId,price});
  await service.recover();
  await service.observe(trade('99',1));
  await service.observe(trade('102',2));
  const snapshot=await service.snapshot();
  expect(injected).toBe(true);
  expect(discarded).toBe(1);
  expect(delivered).toHaveLength(2);
  expect(snapshot.events.map(e=>e.id)).toEqual(delivered);
  expect(snapshot.alerts.every(a=>!a.enabled)).toBe(true);
 }finally{await pool.end();}
});
it('bounds active and stored levels and enforces the active limit when rearming',async()=>{
 const {pool}=await testDatabase('price_limits');const service=new PriceAlertService(pool);
 try{
 await pool.query(`INSERT INTO price_alerts(id,instrument_id,price,enabled,created_at) SELECT md5(i::text)::uuid,$1,'100',i<=200,0 FROM generate_series(1,201) i`,[instrumentId]);await service.recover();
 await expect(service.create({instrumentId,price:'100'})).rejects.toMatchObject({statusCode:409});
 const disabled=(await service.snapshot()).alerts.find(a=>!a.enabled)!;
 await expect(service.update(disabled.id,1,{enabled:true})).rejects.toMatchObject({statusCode:409});
 const active=(await service.snapshot()).alerts.find(a=>a.enabled)!;await service.update(active.id,1,{enabled:false});await service.update(disabled.id,1,{enabled:true});
 await pool.query(`INSERT INTO price_alerts(id,instrument_id,price,enabled,created_at) SELECT md5(i::text)::uuid,$1,'100',false,0 FROM generate_series(202,1000) i` ,[instrumentId]);
 await expect(service.create({instrumentId,price:'100'})).rejects.toMatchObject({statusCode:409});
 }finally{await pool.end();}
},20000);
it('ignores stale input and clears coverage until the next fresh baseline',async()=>{
 const {pool}=await testDatabase('price_stale');const service=new PriceAlertService(pool);
 try{
 await service.create({instrumentId,price:'100'});await service.observe(trade('99',1));
 await service.observe({...trade('101',2),receivedAt:30000});expect((await service.snapshot()).events).toHaveLength(0);
 await service.observe(trade('101',30001));expect((await service.snapshot()).events).toHaveLength(0);
 await service.observe(trade('99',30002));expect((await service.snapshot()).events).toHaveLength(1);
 }finally{await pool.end();}
},20000);
it('never queues a captured binding after same-chat disconnect/rebind changes its generation',async()=>{
 const {pool}=await testDatabase('price_binding');
 const staleBinding={chatId:'same-chat',generation:1};
 const service=new PriceAlertService(pool,{},()=>staleBinding);
 try{
 await pool.query("UPDATE telegram_integration SET chat_id='same-chat',generation=2 WHERE singleton=true");
 await service.create({instrumentId,price:'100',telegram:true});await service.observe(trade('99',1));await service.observe(trade('101',2));
 const {rows}=await pool.query('SELECT telegram_chat_id,telegram_generation,telegram_status FROM price_alert_events');
 expect(rows).toEqual([{telegram_chat_id:null,telegram_generation:'0',telegram_status:'skipped'}]);
 }finally{await pool.end();}
},20000);
it('freezes and locks the valid binding generation while committing an event',async()=>{
 const {pool}=await testDatabase('price_binding_valid');
 const service=new PriceAlertService(pool,{},()=>({chatId:'same-chat',generation:2}));
 try{
 await pool.query("UPDATE telegram_integration SET chat_id='same-chat',generation=2 WHERE singleton=true");
 await service.create({instrumentId,price:'100',telegram:true});await service.observe(trade('99',1));await service.observe(trade('101',2));
 const {rows}=await pool.query('SELECT telegram_chat_id,telegram_generation,telegram_status FROM price_alert_events');
 expect(rows).toEqual([{telegram_chat_id:'same-chat',telegram_generation:'2',telegram_status:'pending'}]);
 }finally{await pool.end();}
},20000);
it('waits for a concurrent disconnect before deciding whether the captured binding can receive the event',async()=>{
 const {pool}=await testDatabase('price_binding_lock');let captured:(()=>void)|undefined;
 const service=new PriceAlertService(pool,{},()=>{captured?.();return {chatId:'same-chat',generation:1};});
 const blocker=await pool.connect();let pending:Promise<void>|undefined;
 try{
 await pool.query("UPDATE telegram_integration SET chat_id='same-chat',generation=1 WHERE singleton=true");
 await service.create({instrumentId,price:'100',telegram:true});await service.observe(trade('99',1));
 await blocker.query('BEGIN');await blocker.query('UPDATE telegram_integration SET generation=2 WHERE singleton=true');
 const {rows:[{pid}]}=await blocker.query('SELECT pg_backend_pid() AS pid');
 const started=new Promise<void>(resolve=>{captured=resolve;});pending=service.observe(trade('101',2));await started;
 let blocked=false;
 for(let attempt=0;attempt<100&&!blocked;attempt++){
  const result=await pool.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked',[pid]);blocked=result.rows[0].blocked;
  if(!blocked)await new Promise(resolve=>setTimeout(resolve,10));
 }
 expect(blocked).toBe(true);await blocker.query('COMMIT');await pending;
 const {rows}=await pool.query('SELECT telegram_chat_id,telegram_generation,telegram_status FROM price_alert_events');
 expect(rows).toEqual([{telegram_chat_id:null,telegram_generation:'0',telegram_status:'skipped'}]);
 }finally{await blocker.query('ROLLBACK');await pending;blocker.release();await pool.end();}
},20000);
it('editing a fired price rearms with a new fresh baseline and respects explicit disable',async()=>{
 const {pool}=await testDatabase('price_edit_rearm');const service=new PriceAlertService(pool);
 try{
 const alert=await service.create({instrumentId,price:'100'});await service.observe(trade('99',1));await service.observe(trade('101',2));
 const edited=await service.update(alert.id,2,{price:'102'});expect(edited).toMatchObject({enabled:true,triggeredAt:null,version:3});
 await service.observe(trade('103',3));expect((await service.snapshot()).events).toHaveLength(1);
 await service.observe(trade('101',4));expect((await service.snapshot()).events).toHaveLength(2);
 const disabled=await service.update(alert.id,4,{price:'104',enabled:false});expect(disabled.enabled).toBe(false);
 await service.observe(trade('105',5));await service.observe(trade('103',6));expect((await service.snapshot()).events).toHaveLength(2);
 }finally{await pool.end();}
},20000);
it('enforces active capacity when editing an inactive price implicitly rearms it',async()=>{
 const {pool}=await testDatabase('price_edit_capacity');const service=new PriceAlertService(pool);
 try{
 await pool.query(`INSERT INTO price_alerts(id,instrument_id,price,enabled,created_at) SELECT md5(i::text)::uuid,$1,'100',i<=200,0 FROM generate_series(1,201) i`,[instrumentId]);await service.recover();
 const inactive=(await service.snapshot()).alerts.find(a=>!a.enabled)!;
 await expect(service.update(inactive.id,1,{price:'101'})).rejects.toMatchObject({statusCode:409});
 const edited=await service.update(inactive.id,1,{price:'101',enabled:false});expect(edited.enabled).toBe(false);
 }finally{await pool.end();}
},20000);

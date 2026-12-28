import {vi,afterEach,beforeAll,afterAll,expect,it} from 'vitest';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,readdir,writeFile} from 'node:fs/promises';
import type {Pool} from 'pg';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {TelegramService} from '../../apps/server/src/telegram/service.ts';
import {AlertRecovery} from '../../apps/server/src/price-alerts/recovery.ts';
import {registerTelegramRoutes} from '../../apps/server/src/telegram/routes.ts';
import {createApp} from '../../apps/server/src/api/app.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';

let pool:Pool;
beforeAll(async()=>{({pool}=await testDatabase('telegram'));});
afterAll(async()=>{await pool?.end();});
const running:{stop:AbortController;task:Promise<void>}[]=[];
afterEach(async()=>{for(const r of running){r.stop.abort();await r.task;}running.length=0;});
const token='123:secret-test-token';
function bot() {
  const updates:unknown[]=[];const sends:Record<string,unknown>[]=[];
  let response={ok:true,error_code:0,parameters:{retry_after:0}};
  const request:typeof fetch=async(url,init)=>{
    const body=JSON.parse(String(init?.body));
    if(String(url).endsWith('/getMe'))return Response.json({ok:true,result:{id:123,is_bot:true,username:'kontur_test_bot',first_name:'Test'}});
    if(String(url).endsWith('/getUpdates')){
      if(updates.length)return Response.json({ok:true,result:updates.splice(0)});
      await new Promise<void>(resolve=>{const timer=setTimeout(resolve,25);init?.signal?.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});});
      return Response.json({ok:true,result:[]});
    }
    if(String(url).endsWith('/sendMessage')){sends.push(body);return Response.json(response);}
    throw Error('Unexpected bot method');
  };
  return {request,updates,sends,reply:(value:typeof response)=>{response=value;}};
}
async function setup(recovery?:AlertRecovery) {
  await pool.query('DELETE FROM price_alert_events');
  await pool.query('DELETE FROM telegram_integration');
  const api=bot();let now=Date.now();
  const service=new TelegramService(pool,token,{fetch:api.request,now:()=>now,recovery});
  await service.initialize();
  return {service,api,advance:(ms:number)=>{now+=ms;}};
}
function start(service:TelegramService){const stop=new AbortController();const task=service.start(stop.signal);running.push({stop,task});return stop;}
async function paired(recovery?:AlertRecovery) {
  const ctx=await setup(recovery);const link=await ctx.service.link();const code=new URL(link.url).searchParams.get('start');
  ctx.api.updates.push({update_id:1,message:{text:'/start '+code,chat:{id:42,type:'private',first_name:'Owner'}}});
  start(ctx.service);await expect.poll(()=>ctx.service.destination()).toBe('42');return ctx;
}
async function event(chat='42',nextAt=0,attempts=0) {
  const id=randomUUID();
  await pool.query(`INSERT INTO price_alert_events(id,alert_id,instrument_id,level,price,direction,market_at,created_at,telegram_chat_id,telegram_status,telegram_next_at,telegram_attempts,telegram_generation)
    VALUES($1,$2,'binance:usdt-perp:BTCUSDT','10','11','up',100,101,$3,'pending',$4,$5,(SELECT generation FROM telegram_integration WHERE singleton=true))`,[id,randomUUID(),chat,nextAt,attempts]);
  return id;
}
async function delivery(id:string){return (await pool.query('SELECT * FROM price_alert_events WHERE id=$1',[id])).rows[0];}

it('stays available without a token and never contacts the network',async()=>{
  const service=new TelegramService(pool,undefined,{fetch:async()=>{throw Error('Network forbidden');}});
  await service.initialize();expect(await service.status()).toMatchObject({configured:false,connected:false});
  await expect(service.link()).rejects.toThrow();expect(service.destination()).toBeNull();
});
it('stores only hashed expiring pair code and consumes it once in a private chat',async()=>{
  const {service,api}=await setup();const link=await service.link();const code=new URL(link.url).searchParams.get('start')!;
  const row=(await pool.query('SELECT * FROM telegram_integration')).rows[0];
  expect(row.pair_hash).toBe(createHash('sha256').update(code).digest('hex'));expect(JSON.stringify(row)).not.toContain(code);
  api.updates.push({update_id:1,message:{text:'/start '+code,chat:{id:-1,type:'group'}}});start(service);
  await expect.poll(async()=>Number((await pool.query('SELECT update_offset FROM telegram_integration')).rows[0].update_offset)).toBe(2);
  expect(service.destination()).toBeNull();
  api.updates.push({update_id:2,message:{text:'/start '+code,chat:{id:42,type:'private',first_name:'Owner'}}});
  await expect.poll(()=>service.destination()).toBe('42');
  api.updates.push({update_id:3,message:{text:'/start '+code,chat:{id:66,type:'private'}}});
  await expect.poll(async()=>Number((await pool.query('SELECT update_offset FROM telegram_integration')).rows[0].update_offset)).toBe(4);
  expect(service.destination()).toBe('42');expect((await service.status()).connected).toBe(true);
  await expect(service.link()).rejects.toThrow();
});
it('rejects expired links and replaces a previous unused link',async()=>{
  const {service,api,advance}=await setup();const old=await service.link();const current=await service.link();advance(600_001);
  api.updates.push(...[old,current].map((link,i)=>({update_id:i+1,message:{text:'/start '+new URL(link.url).searchParams.get('start'),chat:{id:42,type:'private'}}})));
  start(service);await expect.poll(async()=>Number((await pool.query('SELECT update_offset FROM telegram_integration')).rows[0].update_offset)).toBe(3);
  expect(service.destination()).toBeNull();
});
it('backs off empty delivery checks and wakes up on committed work',async()=>{
  const {service}=await paired();
  const query=vi.spyOn(pool,'query');
  try{
    await new Promise(resolve=>setTimeout(resolve,1100));
    const checks=()=>query.mock.calls.filter(([sql])=>String(sql).includes('telegram_attempts=telegram_attempts+1')).length;
    expect(checks()).toBeLessThanOrEqual(1);
    const id=await event();
    service.notifyDelivery();
    await expect.poll(async()=>(await delivery(id)).telegram_status,{timeout:350,interval:20}).toBe('sent');
  }finally{query.mockRestore();}
});
it('sends a durable event with stable id and exact level then restores the binding on restart',async()=>{
  const {service,api}=await paired();const id=await event();
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('sent');
  expect(api.sends).toHaveLength(1);expect(api.sends[0].chat_id).toBe('42');
  for(const part of [id,'BTCUSDT','binance','10','11','↑'])expect(api.sends[0].text).toContain(part);
  const restarted=new TelegramService(pool,token,{fetch:api.request});await restarted.initialize();expect(restarted.destination()).toBe('42');
  expect((await service.status()).pending).toBe(0);
});
it.each(['sent','cleanup'])('does not send twice after a successful delivery and a failed %s write',async step=>{
  const {service,api,advance}=await paired();
  await pool.query(`CREATE SEQUENCE fault;
    CREATE FUNCTION fail_once() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
     IF nextval('fault')=1 THEN RAISE EXCEPTION 'injected'; END IF;
     RETURN NEW;
    END $$;
    CREATE TRIGGER fail_once BEFORE UPDATE OF ${step==='sent'?'telegram_status ON price_alert_events':'error ON telegram_integration'}
      FOR EACH ROW EXECUTE FUNCTION fail_once()`);
  try{
    const id=await event();service.notifyDelivery();
    await expect.poll(()=>api.sends.length).toBe(1);
    await expect.poll(async()=> (await pool.query('SELECT is_called FROM fault')).rows[0].is_called).toBe(true);
    advance(90000);service.notifyDelivery();
    await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('sent');
    expect(api.sends).toHaveLength(1);
    expect((await delivery(id)).telegram_attempts).toBe(1);
  }finally{await pool.query('DROP FUNCTION fail_once() CASCADE; DROP SEQUENCE fault');}
});
it('records a positive reply before the first database confirmation, then removes the receipt',async()=>{
  const recovery=new AlertRecovery('output/receipt-'+randomUUID());
  const {service,api}=await paired(recovery);
  const original=recovery.save.bind(recovery);
  const gate=Promise.withResolvers<void>();
  vi.spyOn(recovery,'save').mockImplementation(async(key,value)=>{
    const stored=await original(key,value);
    await gate.promise;
    return stored;
  });
  const id=await event();
  try{
    service.notifyDelivery();
    await expect.poll(()=>recovery.pending()).toMatchObject([{id}]);
    expect(api.sends).toHaveLength(1);
    expect((await delivery(id)).telegram_status).toBe('pending');
  }finally{gate.resolve();}
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('sent');
  await expect.poll(()=>recovery.pending()).toEqual([]);
  expect(api.sends).toHaveLength(1);
});
it('honours a flushed receipt after interruption before rename and sends only the next event',async()=>{
  const {api}=await paired();
  running[0].stop.abort();await running[0].task;
  const root='output/receipt-stage-'+randomUUID();
  await mkdir(root);
  const id=await event(),next=await event();
  await writeFile(root+'/receipt-'+id+'.json.'+randomUUID()+'.tmp',JSON.stringify({id,at:777}),{flush:true});
  const restarted=new TelegramService(pool,token,{fetch:api.request,recovery:new AlertRecovery(root)});
  await restarted.initialize();
  start(restarted);
  await expect.poll(async()=>(await delivery(next)).telegram_status).toBe('sent');
  expect(api.sends.map(s=>String(s.text).includes(next))).toEqual([true]);
  expect(Number((await delivery(id)).telegram_sent_at)).toBe(777);
  expect(await readdir(root)).toEqual([]);
});

it('restores a confirmed receipt across a process restart after a PostgreSQL failure',async()=>{
  const recovery=new AlertRecovery('output/receipt-'+randomUUID());
  const {service,api}=await paired(recovery);
  await pool.query(`CREATE FUNCTION reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'offline'; END $$;
    CREATE TRIGGER reject_receipt BEFORE UPDATE OF telegram_status ON price_alert_events FOR EACH ROW EXECUTE FUNCTION reject_receipt()`);
  const id=await event();
  const restarted=new TelegramService(pool,token,{fetch:api.request,recovery,now:()=>Date.now()+90000});
  try{
    service.notifyDelivery();
    await expect.poll(()=>recovery.pending()).toMatchObject([{id}]);
    running[0].stop.abort();await running[0].task;
    await restarted.initialize();
    expect((await delivery(id)).telegram_status).toBe('pending');
  }finally{await pool.query('DROP FUNCTION reject_receipt() CASCADE');}
  start(restarted);
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('sent');
  expect(api.sends).toHaveLength(1);
  await expect.poll(()=>recovery.pending()).toEqual([]);
});
it('honours Telegram retry_after without allowing long polling to block delivery',async()=>{
  const {service,api,advance}=await paired();api.reply({ok:false,error_code:429,parameters:{retry_after:30}});const id=await event();
  await expect.poll(async()=>(await delivery(id)).telegram_attempts).toBe(1);
  const row=await delivery(id);expect(row.telegram_status).toBe('pending');expect(Number(row.telegram_next_at)).toBeGreaterThan(Date.now()+25_000);
  api.reply({ok:true,error_code:0,parameters:{retry_after:0}});advance(31_000);
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('sent');expect((await service.status()).failed).toBe(0);
});
it('marks a blocked bot permanently failed and exposes a scrubbed actionable error',async()=>{
  const {service,api}=await paired();api.reply({ok:false,error_code:403,parameters:{retry_after:0}});const id=await event();
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('failed');
  const status=await service.status();expect(status.failed).toBe(1);expect(status.error).toBeTruthy();expect(JSON.stringify(status)).not.toContain(token);
});
it('disconnect cancels queued deliveries and invalidates outstanding codes before any rebind',async()=>{
  const {service,api}=await paired();await service.disconnect();const id=await event();
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('skipped');expect(api.sends).toHaveLength(0);
  expect(service.destination()).toBeNull();const restart=new TelegramService(pool,token,{fetch:api.request});await restart.initialize();expect(restart.destination()).toBeNull();
});
it('changing token cancels old destination and queued messages',async()=>{
  const {api}=await paired();for(const r of running){r.stop.abort();await r.task;}running.length=0;
  const id=await event();const replacement=new TelegramService(pool,'456:new-secret',{fetch:api.request});await replacement.initialize();
  expect(replacement.destination()).toBeNull();expect((await delivery(id)).telegram_status).toBe('skipped');
});
it('does not send a sixth attempt after a crash consumed the last delivery lease',async()=>{
  const {service,api}=await paired();const id=await event('42',0,5);
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('failed');
  expect(api.sends).toHaveLength(0);expect((await service.status()).failed).toBe(1);
});
it('cancels frozen pending delivery before binding a different chat',async()=>{
  const {service,api}=await paired();const id=await event('42',Date.now()+60_000);
  await service.disconnect();expect((await delivery(id)).telegram_status).toBe('skipped');
  const link=await service.link();
  api.updates.push({update_id:2,message:{text:'/start '+new URL(link.url).searchParams.get('start'),chat:{id:99,type:'private'}}});
  await expect.poll(()=>service.destination()).toBe('99');
  expect((await delivery(id)).telegram_status).toBe('skipped');expect(api.sends).toHaveLength(0);
});
it('skips an event frozen for an older generation of the same chat',async()=>{
  const {service,api}=await paired();const oldBinding=service.destinationBinding()!;
  await service.disconnect();const link=await service.link();
  api.updates.push({update_id:2,message:{text:'/start '+new URL(link.url).searchParams.get('start'),chat:{id:42,type:'private'}}});
  await expect.poll(()=>service.destination()).toBe('42');
  expect(service.destinationBinding()).toEqual({chatId:'42',generation:oldBinding.generation+1});
  const id=await event('42',Date.now()+60_000);
  await pool.query('UPDATE price_alert_events SET telegram_generation=$2,telegram_next_at=0 WHERE id=$1',[id,oldBinding.generation]);
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('skipped');
  expect(api.sends).toHaveLength(0);expect(service.destination()).toBe('42');
});
it('disconnect waits for an event transaction holding the binding lock before cancelling its delivery',async()=>{
  const {service}=await paired();for(const r of running){r.stop.abort();await r.task;}running.length=0;
  const client=await pool.connect();const id=randomUUID();
  try{
    await client.query('BEGIN');await client.query('SELECT chat_id FROM telegram_integration WHERE singleton=true FOR UPDATE');
    await client.query(`INSERT INTO price_alert_events(id,alert_id,instrument_id,level,price,direction,market_at,created_at,telegram_chat_id,telegram_status)
      VALUES($1,$2,'binance:usdt-perp:BTCUSDT','10','11','up',100,101,'42','pending')`,[id,randomUUID()]);
    const disconnect=service.disconnect();
    await expect.poll(async()=>Number((await pool.query("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%telegram_integration%'")).rows[0].count)).toBeGreaterThan(0);
    await client.query('COMMIT');await disconnect;
    expect((await delivery(id)).telegram_status).toBe('skipped');
  }finally{await client.query('ROLLBACK');client.release();}
});
it('sends while a long poll stays unresolved and aborts both workers cleanly',async()=>{
  const {api}=await paired();for(const r of running){r.stop.abort();await r.task;}running.length=0;
  let polling=false;
  const service=new TelegramService(pool,token,{fetch:async(url,init)=>{
    if(String(url).endsWith('/getUpdates')){
      polling=true;
      await new Promise<void>(resolve=>{init?.signal?.addEventListener('abort',()=>resolve(),{once:true});});
      return Response.json({ok:true,result:[]});
    }
    return api.request(url,init);
  }});
  await service.initialize();start(service);const id=await event();
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('sent');expect(polling).toBe(true);
});
it('waits for the reply to an in-flight send on shutdown without starting another send',async()=>{
  const {api}=await paired();
  running[0].stop.abort();await running[0].task;
  const gate=Promise.withResolvers<void>();
  const service=new TelegramService(pool,token,{fetch:async(url,init)=>{
    const response=await api.request(url,init);
    if(String(url).endsWith('/sendMessage')){
      await gate.promise;
      init?.signal?.throwIfAborted();
    }
    return response;
  }});
  await service.initialize();
  const first=await event(),second=await event();
  const stop=start(service);
  try{
    await expect.poll(()=>api.sends.length).toBe(1);
    stop.abort();
  }finally{gate.resolve();}
  await running[1].task;
  expect(await delivery(first)).toMatchObject({telegram_status:'sent',telegram_attempts:1});
  expect(await delivery(second)).toMatchObject({telegram_status:'pending',telegram_attempts:0});
  expect(api.sends).toHaveLength(1);
});

it('returns a claimed final attempt when shutdown arrives before the network call',async()=>{
  const {api}=await paired();
  running[0].stop.abort();await running[0].task;
  const stop=new AbortController();
  const db={
    connect:pool.connect.bind(pool),
    query:async(sql:string,args?:unknown[])=>{
      const result=await pool.query(sql,args);
      if(sql.includes('FOR UPDATE SKIP LOCKED')&&result.rowCount)stop.abort();
      return result;
    },
  } as unknown as Pool;
  const service=new TelegramService(db,token,{fetch:api.request});
  await service.initialize();
  const id=await event('42',0,4);
  const task=service.start(stop.signal);
  running.push({stop,task});
  await expect.poll(()=>stop.signal.aborted).toBe(true);
  await task;
  expect(api.sends).toHaveLength(0);
  expect(await delivery(id)).toMatchObject({telegram_status:'pending',telegram_attempts:4,telegram_next_at:'0'});
  const restart=new TelegramService(pool,token,{fetch:api.request});
  await restart.initialize();start(restart);
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('sent');
  expect(api.sends).toHaveLength(1);
});

it('retries network timeouts with scrubbed errors and stops at five attempts',async()=>{
  const {service,api,advance}=await paired();
  for(const r of running){r.stop.abort();await r.task;}running.length=0;
  const broken=new TelegramService(pool,token,{now:()=>Date.now()+clock,fetch:async(url,init)=>{
    if(String(url).endsWith('/sendMessage'))throw Error('Network failed https://api.telegram.org/bot'+token+'/sendMessage');
    return api.request(url,init);
  }});
  let clock=0;await broken.initialize();const id=await event();start(broken);
  for(let attempts=1;attempts<=5;attempts++) {
    await expect.poll(async()=>(await delivery(id)).telegram_attempts).toBe(attempts);
    clock+=600_000;advance(600_000);
  }
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('failed');
  expect(JSON.stringify(await broken.status())).not.toContain(token);
  expect((await delivery(id)).telegram_error).not.toContain(token);
});
it('restores persisted getUpdates offset and sends pending work after restart',async()=>{
  const {service,api}=await paired();for(const r of running){r.stop.abort();await r.task;}running.length=0;
  const id=await event();const offsets:number[]=[];
  const restart=new TelegramService(pool,token,{fetch:async(url,init)=>{
    if(String(url).endsWith('/getUpdates'))offsets.push(JSON.parse(String(init?.body)).offset);
    return api.request(url,init);
  }});
  await restart.initialize();start(restart);
  await expect.poll(async()=>(await delivery(id)).telegram_status).toBe('sent');
  expect(offsets[0]).toBe(2);expect(service.destination()).toBe('42');
});
it('inherits owner session and CSRF enforcement on all Telegram routes',async()=>{
  const {service}=await setup();const origin='http://127.0.0.1';const session={expiresAt:Date.now()+60_000,csrf:'telegram-test'};
  const app=createApp({origin,secureCookie:false,ownerHash:await hashPassword('test-owner-long-password'),
    sessions:{saveSession:async()=>{},getSession:async()=>session,deleteSession:async()=>{}}});
  registerTelegramRoutes(app,service);
  try{
    for(const [method,url] of [['GET','/api/telegram'],['POST','/api/telegram/link'],['DELETE','/api/telegram']] as const)
      expect((await app.inject({method,url})).statusCode).toBe(401);
    const cookie='kontur_session='+'a'.repeat(64);
    for(const [method,url] of [['POST','/api/telegram/link'],['DELETE','/api/telegram']] as const)
      expect((await app.inject({method,url,headers:{cookie,origin}})).statusCode).toBe(403);
    const headers={cookie,origin,'x-csrf-token':session.csrf};
    expect((await app.inject({url:'/api/telegram',headers})).json()).toMatchObject({configured:true,connected:false});
    const link=await app.inject({method:'POST',url:'/api/telegram/link',headers});
    expect(link.statusCode).toBe(200);expect(link.json().url).toMatch(/^https:\/\/t.me\/kontur_test_bot\?start=/);
    expect((await app.inject({method:'DELETE',url:'/api/telegram',headers})).statusCode).toBe(204);
  }finally{await app.close();}
});

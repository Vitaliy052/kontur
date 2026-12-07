import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import fastifyStatic from '@fastify/static';
import {createApp} from '../../apps/server/src/api/app.ts';
import {registerOwnerRoutes} from '../../apps/server/src/api/owner.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {createInstrumentMetrics} from '../../apps/server/src/market/instrument-metrics.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {runReplay} from './run.ts';
import {testDatabase} from './test-database.ts';
import {installPriceAlertServices} from '../../apps/server/src/price-alerts/install.ts';

// Dedicated local replay server. Never uses the owner's database or browser session.
const {pool,schema}=await testDatabase('e2e');
const store=new Store(pool),origin='http://127.0.0.1:4196',password='audit-replay-test-only';
const replayAt=Math.floor(Date.now()/180000)*180000;
let injectedAt=Math.max(Date.now(),replayAt+23000),injected=0;
let engine:Engine|undefined;
const app=createApp({origin,ownerHash:await hashPassword(password),secureCookie:false,sessions:store,
  data:{bootstrap:()=>engine!.bootstrap(),chart:(...args)=>engine!.chart(...args),
    chartArchive:(id,before,limit,view)=>engine!.chart(id,before,limit,{days:30,...view}),
    feed:(...args)=>store.feed(...args),feedCursor:()=>store.feedCursor()}});
try {
  engine=new Engine(store,await store.currentSettings(),app);
  app.get('/api/btc-guard',async()=>engine!.btcGuardStatus());
  await installPriceAlertServices(app,engine,pool);
  registerOwnerRoutes(app,store,engine,createInstrumentMetrics(store));
  // Test-only injection route on this isolated server, behind normal auth/CSRF.
  app.post('/api/test/price-trade',async(request,reply)=>{
    const value=request.body as {price?:unknown};
    if(typeof value?.price!=='string'||!/^\d{1,8}(?:\.\d{1,8})?$/.test(value.price))return reply.code(400).send({error:'Invalid test price'});
    const eventAt=Math.max(Date.now(),++injectedAt);
    await engine!.observe({kind:'trade',instrumentId:'binance:usdt-perp:SOLUSDT',eventAt,receivedAt:eventAt,
      tradeId:'price-test-'+(++injected),price:value.price,qtyBase:'1',quoteTurnover:'100',source:'aggTrade',quality:'complete'});
    return {ok:true};
  });
  await app.register(fastifyStatic,{root:resolve('.pg/audit-web')});
  await engine.recover();
  await runReplay(engine,{startAt:replayAt,speed:Infinity});
  await app.listen({host:'127.0.0.1',port:4196});
  console.log(JSON.stringify({origin,schema,synthetic:true,externalExchangeRequests:0}));
  // Price crossings deliberately change the market; run them after the fixed replay chart assertions.
  for(const files of [['tests/e2e/crosshair.spec.ts','tests/e2e/vertical.spec.ts'],['tests/e2e/price-alerts-replay.spec.ts']]) {
    const child=spawn(process.execPath,['node_modules/@playwright/test/cli.js','test',...files,'--reporter=line'],{
      env:{...process.env,TEST_ORIGIN:origin,TEST_OWNER_PASSWORD:password,TEST_LIVE:'',TEST_PRICE_REPLAY:'1',TEST_REPLAY:'1',
        PLAYWRIGHT_CHANNEL:process.env.PLAYWRIGHT_CHANNEL??'msedge'},stdio:'inherit'});
    process.exitCode=await new Promise<number>((resolve,reject)=>{
      child.once('error',reject);child.once('exit',code=>resolve(code??1));
    });
    if(process.exitCode)break;
  }
} finally {engine?.clearOutput();await app.close();await pool.end();}

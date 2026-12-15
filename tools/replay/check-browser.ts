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
import {sharedNativeRequests} from '../../apps/server/src/market/chart-history.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';

// Dedicated local replay server. Never uses the owner's database or browser session.
const {pool,schema}=await testDatabase('e2e');
const store=new Store(pool),origin='http://127.0.0.1:4196',password='audit-replay-test-only';
const replayAt=Math.floor(Date.now()/180000)*180000;
let injectedAt=Math.max(Date.now(),replayAt+23000),injected=0;
let engine:Engine|undefined;
let historyFailure=false;
const sourceCalls=new Map<string,number>();
const listingAt=frameBucket(Date.now(),'1m')-4*frameMs('1m');
const native=process.env.TEST_SHARED_HISTORY==='1'?sharedNativeRequests(async(_id,before,limit,frame)=>{
  const key=_id+'|'+frame;sourceCalls.set(key,(sourceCalls.get(key)??0)+1);
  if(historyFailure&&_id.startsWith('binance:'))throw Error('REST 429 · isolated fixture');
  if(frame==='1h')await new Promise(r=>setTimeout(r,1500));
  return Array.from({length:limit},(_,i)=>({openAt:before-(limit-i)*frameMs(frame),open:'100',high:'104',low:'99',close:'102',
    turnover:'20000',quality:'complete' as const,revision:0,final:before-(limit-i-1)*frameMs(frame)<=Date.now()}))
    .filter(bar=>!_id.endsWith(':NEWUSDT')||bar.openAt>=frameBucket(listingAt,frame));
}):undefined;
const app=createApp({origin,ownerHash:await hashPassword(password),secureCookie:false,sessions:store,
  data:{bootstrap:()=>engine!.bootstrap(),chart:(...args)=>engine!.chart(...args),
    chartArchive:(id,before,limit,view)=>engine!.chart(id,before,limit,{days:30,native,load:native?(id,before,limit)=>native(id,before,limit,'3m'):undefined,...view}),
    chartCurrent:native?async(id,frame)=>{const before=frameBucket(Date.now(),frame)+frameMs(frame);return {bars:await native(id,before,3,frame),asOf:native.asOf?.(id,before,3,frame)??Date.now()};}:undefined,
    feed:(...args)=>store.feed(...args),feedCursor:()=>store.feedCursor()}});
try {
  engine=new Engine(store,await store.currentSettings(),app);
  app.get('/api/btc-guard',async()=>engine!.btcGuardStatus());
  await installPriceAlertServices(app,engine,pool);
  registerOwnerRoutes(app,store,engine,createInstrumentMetrics(store));
  if(native)app.post('/api/test/history-failure',async request=>{
    historyFailure=(request.body as {fail?:boolean}).fail===true;
    engine!.status('binance',{state:historyFailure?'recovering':'live',at:Date.now(),active:1,selected:1,ready:1});
    return {ok:true};
  });
  if(native)app.get('/api/test/history-stats',async()=>({sourceCalls:Object.fromEntries(sourceCalls),cache:native.stats?.()}));
  // Test-only injection route on this isolated server, behind normal auth/CSRF.
  app.post('/api/test/price-trade',async(request,reply)=>{
    const value=request.body as {price?:unknown};
    if(typeof value?.price!=='string'||!/^\d{1,8}(?:\.\d{1,8})?$/.test(value.price))return reply.code(400).send({error:'Invalid test price'});
    const eventAt=Math.max(Date.now(),++injectedAt);
    await engine!.observe({kind:'trade',instrumentId:'binance:usdt-perp:SOLUSDT',eventAt,receivedAt:eventAt,
      tradeId:'price-test-'+(++injected),price:value.price,qtyBase:'1',quoteTurnover:'100',source:'aggTrade',quality:'complete'});
    return {ok:true};
  });
  await app.register(fastifyStatic,{root:resolve(process.env.REPLAY_WEB_ROOT??'.pg/audit-web')});
  await engine.recover();
  await runReplay(engine,{startAt:replayAt,speed:Infinity});
  if(native)await store.saveInstruments('binance',['SOLUSDT','CANCELUSDT','NEWUSDT'].map(symbol=>({id:'binance:usdt-perp:'+symbol,exchange:'binance',symbol,base:symbol.slice(0,-4),
    tickSize:'0.01',qtyStep:'0.01',price:'102',turnover24h:'1000000',updatedAt:Date.now()})));
  if(native)await store.saveInstruments('bybit',[{id:'bybit:usdt-perp:SOLUSDT',exchange:'bybit',symbol:'SOLUSDT',base:'SOL',
    tickSize:'0.01',qtyStep:'0.01',price:'102',turnover24h:'1000000',updatedAt:Date.now()}]);
  await app.listen({host:'127.0.0.1',port:4196});
  console.log(JSON.stringify({origin,schema,synthetic:true,externalExchangeRequests:0}));
  // Price crossings deliberately change the market; run them after the fixed replay chart assertions.
  for(const files of process.env.TEST_SHARED_HISTORY==='1'?[['tests/e2e/shared-history-replay.spec.ts']]:[['tests/e2e/crosshair.spec.ts','tests/e2e/vertical.spec.ts'],['tests/e2e/price-alerts-replay.spec.ts']]) {
    const child=spawn(process.execPath,['node_modules/@playwright/test/cli.js','test',...files,'--reporter=line'],{
      env:{...process.env,TEST_ORIGIN:origin,TEST_OWNER_PASSWORD:password,TEST_LIVE:'',TEST_PRICE_REPLAY:'1',TEST_REPLAY:'1',
        PLAYWRIGHT_CHANNEL:process.env.PLAYWRIGHT_CHANNEL??'msedge'},stdio:'inherit'});
    process.exitCode=await new Promise<number>((resolve,reject)=>{
      child.once('error',reject);child.once('exit',code=>resolve(code??1));
    });
    if(process.exitCode)break;
  }
} finally {engine?.clearOutput();await app.close();await pool.end();}

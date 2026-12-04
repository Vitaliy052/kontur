// Isolated load-test child process. Never imported by the application.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';
import {monitorEventLoopDelay,performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import fastifyStatic from '@fastify/static';
import {createApp as originalApp} from '../../apps/server/src/api/app.ts';
import {registerOwnerRoutes} from '../../apps/server/src/api/owner.ts';
import {createInstrumentMetrics} from '../../apps/server/src/market/instrument-metrics.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {history,trade} from './scaling-fixtures.ts';
import {testDatabase} from './test-database.ts';
import {installPriceAlertServices} from '../../apps/server/src/price-alerts/install.ts';

function loadHistory(at:number) {
  const bar=history(at)[0];
  return Array.from({length:200},(_,i)=>({...bar,openAt:at-(200-i)*180000}));
}

const cap=Number(process.env.LOAD_CONNECTION_LIMIT??16);
if(!Number.isInteger(cap)||cap<16||cap>2048) throw Error('Invalid diagnostic connection cap');
const apiPath=resolve('apps/server/src/api/app.ts');
const original=await readFile(apiPath,'utf8');
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
let createApp=originalApp;
if(cap!==16) {
  const marker='peers.size>=16';
  if(original.split(marker).length!==2) throw Error('Connection-limit source changed: review harness');
  // Only for this child: raise the admission guard. Production module remains untouched.
  // Resolve its unchanged relative imports from the original directory.
  const diagnostic=original.replace(marker,`peers.size>=${cap}`).replace(/from (['"])(\.[^'"]+)\1/g,
    (_all,quote:string,path:string)=>`from ${quote}${pathToFileURL(resolve(dirname(apiPath),path)).href}${quote}`);
  await mkdir('.pg/scaling-load',{recursive:true});
  const file=resolve(`.pg/scaling-load/app-cap-${cap}.ts`);
  await writeFile(file,diagnostic);
  createApp=(await import(pathToFileURL(file).href)).createApp;
}
const {pool,schema}=await testDatabase('load');
const store=new Store(pool);
const settings=await store.currentSettings();
const origin='http://127.0.0.1:4198';
let engine:Engine;
const app=createApp({origin,ownerHash:await hashPassword('stage1-local-synthetic'),secureCookie:false,sessions:store,
  data:{bootstrap:()=>engine.bootstrap(),chart:(...args)=>engine.chart(...args),
    chartArchive:(id,before,limit,view)=>engine.chart(id,before,limit,{days:30,...view}),
    feed:(...args)=>store.feed(...args),feedCursor:()=>store.feedCursor()}});
engine=new Engine(store,settings,app);
await installPriceAlertServices(app,engine,pool);
registerOwnerRoutes(app,store,engine,createInstrumentMetrics(store));
await app.register(fastifyStatic,{root:resolve('.pg/scaling-stage1-web')});
await engine.recover();
const ids=Array.from({length:144},(_,i)=>(i%2?'bybit':'binance')+':usdt-perp:LOAD'+String(i).padStart(3,'0')+'USDT');
const now=Date.now(),openAt=Math.floor(now/180000)*180000;
for(const id of ids) {
  const oi=Array.from({length:61},(_,i)=>({time:now-(60-i)*60000,base:'500000',mark:'20',markAt:now-(60-i)*60000}));
  const bars=loadHistory(openAt);
  await store.saveBars(id,bars);
  engine.seed(id,bars,now-3600000,oi);
  for(const offset of [3600000,1200000,...Array.from({length:61},(_,i)=>(60-i)*1000)]) await engine.observe({...trade(0,'100'),instrumentId:id,
    eventAt:now-offset,receivedAt:now-offset,tradeId:'warm'+offset});
}
for(const exchange of ['binance','bybit'] as const) engine.status(exchange,
  {state:'live',at:Date.now(),active:72,selected:72,ready:72,reason:'Synthetic isolated load'});
const loop=monitorEventLoopDelay({resolution:10});loop.enable();
let cpu=process.cpuUsage(),started=performance.now(),rssPeak=process.memoryUsage().rss,poolWaitPeak=0;
const memory=setInterval(()=>{rssPeak=Math.max(rssPeak,process.memoryUsage().rss);poolWaitPeak=Math.max(poolWaitPeak,pool.waitingCount);},100).unref();
const commitTimes=new Map<string,string>();
const commit=store.commit.bind(store);
store.commit=async(...args)=>{const s=await commit(...args);if(s)commitTimes.set(s.id,String(process.hrtime.bigint()));return s;};
let serial=0;
function summary(values:number[]) {
  const sorted=[...values].sort((a,b)=>a-b);
  const q=(p:number)=>sorted.length?sorted[Math.ceil(p*sorted.length)-1]:null;
  return {samples:sorted.length,p50:q(.5),p95:q(.95),p99:q(.99),max:sorted.at(-1)??null};
}
async function action(kind:string,arg:any) {
  if(kind==='sessions') {
    const cookies:string[]=[];
    for(let i=0;i<arg.count;i++) {
      const token=randomBytes(32).toString('hex');
      await store.saveSession(digest(token),{expiresAt:Date.now()+3600000,csrf:randomBytes(16).toString('hex')});
      cookies.push('kontur_session='+token);
    }
    return {cookies}; // IPC only: never persisted or printed.
  }
  if(kind==='reset') {
    cpu=process.cpuUsage();started=performance.now();rssPeak=process.memoryUsage().rss;poolWaitPeak=0;loop.reset();return {};
  }
  if(kind==='market') {
    const t0=performance.now(),times:number[]=[],scheduleLag:number[]=[];
    const count=Math.floor(arg.durationMs*arg.rate/1000);
    for(let batch=0;batch<count;batch+=100) {
      await sleep(Math.max(0,t0+batch*1000/arg.rate-performance.now()));
      const pending:Promise<void>[]=[];
      for(let j=batch;j<Math.min(batch+100,count);j++) {
        const id=ids[j%ids.length],at=Date.now(),before=performance.now();
        scheduleLag.push(Math.max(0,before-(t0+j*1000/arg.rate)));
        const event=j%5===0?{kind:'oi' as const,instrumentId:id,eventAt:at,receivedAt:at,
          point:{time:at,base:'500000',mark:'20',markAt:at}}:
          {...trade(0,'100'),instrumentId:id,eventAt:at,receivedAt:at,tradeId:'live'+serial++,
            source:id.startsWith('binance')?'aggTrade' as const:'publicTrade' as const};
        pending.push(engine.observe(event).then(()=>{times.push(performance.now()-before);}));
      }
      await Promise.all(pending);
    }
    await engine.maintenance(Date.now(),false);
    return {offered:count,completed:times.length,elapsedMs:performance.now()-t0,
      observedRate:times.length*1000/(performance.now()-t0),processingMs:summary(times),scheduleLagMs:summary(scheduleLag)};
  }
  if(kind==='signal') {
    const symbol='BURST'+String(serial++).padStart(6,'0')+'USDT',id='binance:usdt-perp:'+symbol;
    const at=Date.now(),start=String(process.hrtime.bigint());
    engine.seed(id,loadHistory(Math.floor(at/180000)*180000),Math.floor(at/180000)*180000);
    await engine.observe({...trade(0,'100','400000'),instrumentId:id,eventAt:at,receivedAt:at,tradeId:'burst'+serial});
    const saved=(await pool.query('SELECT value FROM signals WHERE instrument_id=$1',[id])).rows[0]?.value;
    if(!saved) throw Error('Signal was not committed');
    return {id:saved.id,symbol,inputNs:start,commitNs:commitTimes.get(saved.id),seq:saved.seq};
  }
  if(kind==='stats') {
    const elapsedMs=performance.now()-started,usage=process.cpuUsage(cpu);
    return {elapsedMs,cpuMicros:usage,cpuOneCorePercent:(usage.user+usage.system)/10/elapsedMs,
      rssBytes:process.memoryUsage().rss,rssPeakBytes:rssPeak,eventLoopP95Ms:loop.percentile(95)/1e6,
      eventLoopP99Ms:loop.percentile(99)/1e6,poolWaitPeak,poolConnections:pool.totalCount,
      schemaBytes:Number((await pool.query(`SELECT coalesce(sum(pg_total_relation_size(c.oid)),0) AS bytes
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind='r'`,[schema])).rows[0].bytes)};
  }
  if(kind==='shutdown') {await shutdown();return {};}
  throw Error('Unknown load-control action');
}
let closing=false;
async function shutdown() {
  if(closing)return;closing=true;clearInterval(memory);loop.disable();engine.clearOutput();await app.close();await pool.end();
}
process.on('message',message=>{
  const m=message as {request:number;kind:string;arg:any};
  void action(m.kind,m.arg).then(result=>process.send?.({request:m.request,result}),
    error=>process.send?.({request:m.request,error:String(error)}));
});
process.on('disconnect',()=>void shutdown().finally(()=>process.exit()));
await app.listen({host:'127.0.0.1',port:4198});
process.send?.({ready:true,origin,schema,ids,cap,originalApiSha256:digest(original),rules:profile});

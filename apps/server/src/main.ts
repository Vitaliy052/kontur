import {access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {Pool} from 'pg';
import staticFiles from '@fastify/static';
import {createApp} from './api/app.ts';
import {Store} from './storage/store.ts';
import {Engine} from './market/engine.ts';
import {binanceAdapter,binanceTransport} from './exchanges/binance/adapter.ts';
import {supervise} from './market/supervisor.ts';
import {registerOwnerRoutes} from './api/owner.ts';
import {registerWatchlistRoutes} from './api/watchlist.ts';
import {bybitAdapter,bybitTransport} from './exchanges/bybit/adapter.ts';
import {registerListings} from './listings/index.ts';
import {bucket,symbolSchema} from '../../../packages/contracts/src/market.ts';
import {runReplay} from '../../../tools/replay/run.ts';
import {createTrace} from '../../../tools/replay/session.ts';
import {sharedNativeRequests} from './market/chart-history.ts';
import {createInstrumentMetrics} from './market/instrument-metrics.ts';
import type {Adapter} from './exchanges/adapter.ts';
import {frameBucket,frameMs} from '../../../packages/contracts/src/time.ts';
import type {Bar} from '../../../packages/contracts/src/market.ts';
import {installPriceAlertServices} from './price-alerts/install.ts';

const host=process.env.HOST??'127.0.0.1';
const port=Number(process.env.PORT??4178);
const origin=process.env.PUBLIC_ORIGIN??'http://127.0.0.1:'+port;
const local=['127.0.0.1','localhost','::1'].includes(host);
const secureCookie=origin.startsWith('https://');
const mode=process.env.KONTUR_MODE??'live';
const barDays=Number(process.env.BAR_RETENTION_DAYS??30);
const panelDays=Number(process.env.PANEL_RETENTION_DAYS??14);
if([barDays,panelDays].some(days=>!Number.isInteger(days)||days<1||days>365)) throw Error('Горизонт хранения должен быть от 1 до 365 дней');
if(!['live','replay'].includes(mode)) throw Error('Недопустимый KONTUR_MODE');
if((!secureCookie||mode==='replay')&&!local) throw Error('Для внешнего доступа нужен HTTPS и live-режим');
const database=process.env.DATABASE_URL;
const ownerHash=process.env.OWNER_PASSWORD_HASH;
if(!database||!ownerHash) throw Error('Нужны DATABASE_URL и OWNER_PASSWORD_HASH');
const rawCap=process.env.BINANCE_DIAGNOSTIC_CAP;
const cap=rawCap?Number(rawCap):undefined;
const symbol=process.env.BINANCE_DIAGNOSTIC_SYMBOL;
if((cap!==undefined&&(!Number.isInteger(cap)||cap<1||!local))||(symbol!==undefined&&(!symbolSchema.safeParse(symbol).success||!local))) {
  throw Error('Диагностические ограничения Binance доступны на локальном стенде');
}

const pool=new Pool({connectionString:database,max:12,connectionTimeoutMillis:5000,query_timeout:12000});
pool.on('error',error=>console.error('PostgreSQL:',error.message));
const store=new Store(pool);
const lease=await pool.connect();
const {rows:[lock]}=await lease.query('SELECT pg_try_advisory_lock(38482058) AS locked');
if(!lock.locked) throw Error('Другой сканер уже использует БД');
let engine:Engine;
const stop=new AbortController();
const adapters={
  binance:binanceAdapter({...binanceTransport,rest:process.env.BINANCE_REST??binanceTransport.rest,ws:process.env.BINANCE_WS??binanceTransport.ws}),
  bybit:bybitAdapter({...bybitTransport,rest:process.env.BYBIT_REST??bybitTransport.rest,ws:process.env.BYBIT_WS??bybitTransport.ws}),
};
const native=mode==='live'?sharedNativeRequests((id,before,limit,frame,signal)=>{
  const [exchange,,symbol]=id.split(':');
  const adapter:Adapter=exchange==='binance'?adapters.binance:adapters.bybit;
  return adapter.loadChartBars?.(symbol,before,limit,AbortSignal.any([stop.signal,...(signal?[signal]:[]),AbortSignal.timeout(12_000)]),frame)??Promise.resolve([]);
}):undefined;
const archive=native?((id:string,before:number,limit:number,signal?:AbortSignal)=>native(id,before,limit,'3m',signal)):undefined;
const chartCurrentCache=new Map<string,{expires:number;value:Promise<{bars:Bar[];asOf:number}|null>}>();
const app=createApp({origin,ownerHash,secureCookie,sessions:store,ready:async()=>{await pool.query('SELECT 1');},data:{
  bootstrap:()=>engine.bootstrap(),
  chart:(...args)=>engine.chart(...args),
  chartArchive:(id,before,limit,view)=>engine.chart(id,before,limit,{days:30,load:archive,native,...view}),
  chartCurrent:async(id,frame)=>{
    if(!native) return null;
    const key=id+'|'+frame;
    const cached=chartCurrentCache.get(key);
    if(cached&&cached.expires>Date.now()) return cached.value;
    const asOf=Date.now();
    const entry={expires:Infinity,value:(async()=>{
      if((await store.chartInstrument(id))?.status!=='trading') return null;
      const bars=await native(id,frameBucket(asOf,frame)+frameMs(frame),3,frame);
      return {bars,asOf:native.asOf?.(id,frameBucket(asOf,frame)+frameMs(frame),3,frame)??asOf};
    })()};
    chartCurrentCache.set(key,entry);
    if(chartCurrentCache.size>128) chartCurrentCache.delete(chartCurrentCache.keys().next().value!);
    void entry.value.then(()=>{entry.expires=Date.now()+(native.asOf?0:4000);},()=>{
      if(chartCurrentCache.get(key)===entry) chartCurrentCache.delete(key);
    });
    return entry.value;
  },
  feed:(...args)=>store.feed(...args),feedCursor:()=>store.feedCursor(),
}});
engine=new Engine(store,await store.currentSettings(),app);
engine.invalidateHistory=id=>native?.invalidate?.(id);
app.get('/api/chart-cache',async()=>({history:native?.stats?.()??{enabled:false},publicReads:store.chartReadStats}));
app.get('/api/btc-guard',async()=>engine.btcGuardStatus());
const {telegram}=await installPriceAlertServices(app,engine,pool,process.env.TELEGRAM_BOT_TOKEN);
if(mode==='live') await store.pruneSignals(Date.now());
await engine.recover();
const trace=mode==='live'&&process.env.KONTUR_RECORD_PATH
  ? await createTrace(process.env.KONTUR_RECORD_PATH,Number(process.env.KONTUR_RECORD_MAX_BYTES??256*1024*1024)):undefined;
if(trace) {
  engine.trace=trace;
  trace.write({kind:'profile',at:Date.now(),settings:engine.settings});
}
registerOwnerRoutes(app,store,engine,createInstrumentMetrics(store,native,mode==='live'
  ?exchange=>adapters[exchange].loadFunding(AbortSignal.any([stop.signal,AbortSignal.timeout(12_000)])):undefined));
registerWatchlistRoutes(app,store,adapters,stop.signal,native);
const listings=registerListings(app,pool);
const webRoot=fileURLToPath(new URL('../../web/dist/',import.meta.url));
await access(webRoot);
await app.register(staticFiles,{root:webRoot,cacheControl:true,maxAge:0});
await app.listen({host,port});
console.log('Контур · '+origin+' · '+mode);
if(mode==='live') listings.start();
const telegramWork=mode==='live'?telegram.start(stop.signal):Promise.resolve();
void telegramWork.catch(()=>console.error('Telegram: фоновая задача остановилась'));
const background=mode==='replay' ? (async()=>{
  await sleep(Number(process.env.REPLAY_DELAY_MS??7000),undefined,{signal:stop.signal});
  await runReplay(engine,{startAt:process.env.REPLAY_START_AT?Number(process.env.REPLAY_START_AT):bucket(Date.now()),
    speed:Number(process.env.REPLAY_SPEED??1),path:process.env.REPLAY_FILE,signal:stop.signal});
})() : Promise.allSettled([
  supervise(adapters.binance,engine,stop.signal,cap||symbol?{cap,symbol}:undefined),
  supervise(adapters.bybit,engine,stop.signal),
]);
void background.catch(error=>{if(!stop.signal.aborted) console.error('Сканер:',error.message);});
let maintenance=Promise.resolve();
let maintaining=false;
let pruneAt=Date.now()+60_000;
let pruneSignalsAt=pruneAt;
const ticker=setInterval(()=>{
  if(maintaining) return;
  maintaining=true;
  const now=Date.now();
  maintenance=(async()=>{
    await engine.maintenance(now,mode==='live');
    if(mode==='live'&&now>=pruneSignalsAt) {
      pruneSignalsAt=now+60_000;
      await store.pruneSignals(now);
    }
    if(mode==='live'&&now>=pruneAt) {
      pruneAt=now+60*60_000;
      await store.prune(now,barDays,panelDays);
    }
  })().catch(error=>console.error('Хранилище:',error.message)).finally(()=>{maintaining=false;});
},1000).unref();
async function shutdown() {
  if(stop.signal.aborted) return;
  stop.abort();
  clearInterval(ticker);
  await background.catch(()=>{});
  await telegramWork.catch(()=>{});
  await maintenance;
  await engine.maintenance(Date.now(),false).catch(()=>{});
  engine.clearOutput();
  await trace?.close();
  await app.close();
  lease.release(true);
  await pool.end();
}
lease.on('error',error=>{console.error('Потеря блокировки сканера:',error.message);void shutdown();});
process.once('SIGINT',()=>void shutdown());
process.once('SIGTERM',()=>void shutdown());

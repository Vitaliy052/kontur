import {access} from 'node:fs/promises';
import {watchLocalStop} from './local-stop.ts';
import {getDefaultAutoSelectFamilyAttemptTimeout,setDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {databasePools} from './storage/pools.ts';
import {registerStatic} from './api/static.ts';
import {registerPlaybook} from './api/playbook.ts';
import {createApp} from './api/app.ts';
import {Store} from './storage/store.ts';
import {schedulePrune} from './storage/pruning.ts';
import {Engine} from './market/engine.ts';
import {SharedRead} from './market/shared-read.ts';
import {binanceAdapter,binanceTransport} from './exchanges/binance/adapter.ts';
import {ChartNetwork,registerChartNetwork} from './exchanges/chart-network.ts';
import {checkMarketHealth,gracefulMarketStop,supervise} from './market/supervisor.ts';
import {registerOwnerRoutes} from './api/owner.ts';
import {registerWatchlistRoutes} from './api/watchlist.ts';
import {registerVataga} from './api/vataga.ts';
import {DensityService} from './market/density/service.ts';
import {startMarketSample} from './ops/market-sample.ts';
import {FormationService} from './market/formations/service.ts';
import {registerFormationRoutes} from './api/formations.ts';
import {bybitAdapter,bybitTransport} from './exchanges/bybit/adapter.ts';
import {registerListings} from './listings/index.ts';
import {bucket,symbolSchema} from '../../../packages/contracts/src/market.ts';
import {runReplay} from './replay/run.ts';
import {createTrace} from './replay/session.ts';
import {sharedNativeRequests} from './market/chart-history.ts';
import {createInstrumentMetrics} from './market/instrument-metrics.ts';
import type {Adapter} from './exchanges/adapter.ts';
import {frameBucket,frameMs} from '../../../packages/contracts/src/time.ts';
import type {Bar} from '../../../packages/contracts/src/market.ts';
import {installPriceAlertServices} from './price-alerts/install.ts';
import {localRecovery} from './price-alerts/recovery.ts';

const host=process.env.HOST??'127.0.0.1';
const port=Number(process.env.PORT??4178);
const origin=process.env.PUBLIC_ORIGIN??'http://127.0.0.1:'+port;
const local=['127.0.0.1','localhost','::1'].includes(host);
const secureCookie=origin.startsWith('https://');
const mode=process.env.KONTUR_MODE??'live';
// REST and WebSocket connections to the exchanges can take over 250 ms on the
// first working address. Retain the overall request deadlines and custom settings.
if(mode==='live'&&getDefaultAutoSelectFamilyAttemptTimeout()===250)setDefaultAutoSelectFamilyAttemptTimeout(1000);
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

const pools=databasePools(database);
const pool=pools.general;
const store=new Store(pool,pools.writers);
const lease=await pool.connect();
const {rows:[lock]}=await lease.query('SELECT pg_try_advisory_lock(38482058) AS locked');
if(!lock.locked) throw Error('Другой сканер уже использует БД');
let engine:Engine;
const stop=new AbortController();
const chartNetwork=local&&mode==='live'?new ChartNetwork():undefined;
chartNetwork?.setLocalOnly(process.env.CHART_LOCAL_ONLY==='1');
const adapters={
  binance:binanceAdapter({...binanceTransport,rest:process.env.BINANCE_REST??binanceTransport.rest,ws:process.env.BINANCE_WS??binanceTransport.ws},chartNetwork),
  bybit:bybitAdapter({...bybitTransport,rest:process.env.BYBIT_REST??bybitTransport.rest,ws:process.env.BYBIT_WS??bybitTransport.ws},chartNetwork),
};
const native=mode==='live'?sharedNativeRequests((id,before,limit,frame,signal,request)=>{
  const [exchange,,symbol]=id.split(':');
  const adapter:Adapter=exchange==='binance'?adapters.binance:adapters.bybit;
  return adapter.loadChartBars?.(symbol,before,limit,signal?AbortSignal.any([stop.signal,signal]):stop.signal,frame,request)??Promise.resolve([]);
},chartNetwork):undefined;
const archive=native?((id:string,before:number,limit:number,signal?:AbortSignal)=>native(id,before,limit,'3m',signal)):undefined;
const chartCurrentCache=new Map<string,{expires:number;value:SharedRead<{bars:Bar[];asOf:number}|null>}>();
const app=createApp({origin,ownerHash,secureCookie,trustedProxyIp:process.env.TRUSTED_PROXY_IP,sessions:store,ready:async()=>{
  await pool.query('SELECT 1');
  if(mode==='live') checkMarketHealth(engine);
},data:{
  bootstrap:()=>engine.bootstrap(),
  chart:(...args)=>engine.chart(...args),
  chartLayers:(...args)=>engine.chartLayers(...args),
  chartArchive:(id,before,limit,view)=>engine.chart(id,before,limit,{days:30,load:archive,native,...view}),
  chartCurrent:async(id,frame,signal)=>{
    if(!native) return null;
    signal.throwIfAborted();
    const asOf=Date.now(),before=frameBucket(asOf,frame)+frameMs(frame);
    const key=id+'|'+frame+'|'+before;
    const cached=chartCurrentCache.get(key);
    if(cached&&!cached.value.cancelled&&cached.expires>Date.now()) return cached.value.read(signal);
    const entry={expires:Infinity,value:new SharedRead(async stop=>{
      try{
        if((await store.chartInstrument(id))?.status!=='trading')return null;
        const bars=await native(id,before,3,frame,stop);
        return {bars,asOf:native.asOf?.(id,before,3,frame)??asOf};
      }catch(error){
        if(chartCurrentCache.get(key)===entry)chartCurrentCache.delete(key);
        throw error;
      }finally{entry.expires=Date.now()+(native.asOf?0:4000);}
    })};
    chartCurrentCache.set(key,entry);
    if(chartCurrentCache.size>128) chartCurrentCache.delete(chartCurrentCache.keys().next().value!);
    return entry.value.read(signal);
  },
  feed:(...args)=>store.feed(...args),feedCursor:()=>store.feedCursor(),
}});
for(const db of pools.all)db.on('error',err=>app.log.error({err},'Ошибка PostgreSQL'));
lease.on('notification',event=>{
  if(event.channel==='kontur_sessions_revoked') app.revokeAllSessions();
});
await lease.query('LISTEN kontur_sessions_revoked');
engine=new Engine(store,await store.currentSettings(),app);
if(native&&process.env.KONTUR_FORMATIONS!=='0'){
  engine.formations=new FormationService(native,()=>chartNetwork?.signal.aborted??false);
}
registerFormationRoutes(app,engine.formations);
const sharedNatr=registerWatchlistRoutes(app,store,adapters,stop.signal,native,id=>engine.formations?.closedMinutes(id));
if(native){
  engine.density=new DensityService({native,network:chartNetwork,natr:sharedNatr,
    rest:process.env.BINANCE_REST??binanceTransport.rest,
    url:process.env.BINANCE_DEPTH_WS??(process.env.BINANCE_WS??binanceTransport.ws).replace('/market/stream','/public/stream'),
    minutes:engine.formations?id=>engine.formations?.closedMinutes(id):undefined});
}
app.get('/api/densities',async()=>engine.density?.list(Date.now())??null);
engine.invalidateHistory=(id,frame)=>native?.invalidate?.(id,undefined,undefined,frame);
if(chartNetwork)registerChartNetwork(app,chartNetwork);
app.get('/api/chart-cache',async()=>({history:native?.stats?.()??{enabled:false},publicReads:store.chartReadStats}));
app.get('/api/btc-guard',async()=>engine.btcGuardStatus());
const recovery=local&&mode==='live'?localRecovery(database):undefined;
const {telegram}=await installPriceAlertServices(app,engine,pool,process.env.TELEGRAM_BOT_TOKEN,recovery);
if(mode==='live') await store.pruneSignals(Date.now());
await engine.recover();
const trace=mode==='live'&&process.env.KONTUR_RECORD_PATH
  ? await createTrace(process.env.KONTUR_RECORD_PATH,Number(process.env.KONTUR_RECORD_MAX_BYTES??256*1024*1024)):undefined;
if(trace) {
  engine.trace=trace;
  trace.write({kind:'profile',at:Date.now(),settings:engine.settings});
}
registerOwnerRoutes(app,store,engine,createInstrumentMetrics(store,native,mode==='live'
  ?(exchange,signal)=>adapters[exchange].loadFunding(AbortSignal.any([stop.signal,signal,AbortSignal.timeout(12_000)])):undefined,sharedNatr));
if(local&&!process.env.TRUSTED_PROXY_IP&&['127.0.0.1','localhost','[::1]'].includes(new URL(origin).hostname)){
  registerVataga(app);
}
if(mode==='live')registerPlaybook(app,store,stop.signal,chartNetwork);
const listings=registerListings(app,pool);
const webRoot=fileURLToPath(new URL('../../web/dist/',import.meta.url));
await access(webRoot);
await registerStatic(app,webRoot);
await app.listen({host,port});
if(local&&mode==='live'&&process.env.KONTUR_SAMPLE_MINUTES){
  startMarketSample(engine,Number(process.env.KONTUR_SAMPLE_MINUTES),stop.signal,()=>({
    paired:adapters.binance.pairedStats?.(),traffic:chartNetwork?.streams.snapshot().binance,
    liveOi:chartNetwork?.traffic.liveOi,historyOi:chartNetwork?.traffic.oi,
  }));
}
app.log.warn({event:'started',mode,port},'Контур запущен');
if(mode==='live') listings.start();
const telegramWork=mode==='live'?telegram.start(stop.signal):Promise.resolve();
void telegramWork.catch(err=>app.log.error({err},'Telegram: фоновая задача остановилась'));
const background=mode==='replay' ? (async()=>{
  await sleep(Number(process.env.REPLAY_DELAY_MS??7000),undefined,{signal:stop.signal});
  await runReplay(engine,{startAt:process.env.REPLAY_START_AT?Number(process.env.REPLAY_START_AT):bucket(Date.now()),
    speed:Number(process.env.REPLAY_SPEED??1),path:process.env.REPLAY_FILE,signal:stop.signal});
})() : Promise.all([
  supervise(adapters.binance,engine,stop.signal,cap||symbol?{cap,symbol}:undefined,app.log),
  supervise(adapters.bybit,engine,stop.signal,undefined,app.log),
]);
void background.catch(err=>{if(!stop.signal.aborted) app.log.error({err},'Ошибка сканера');});
let maintenance=Promise.resolve();
let maintaining=false;
const pruneSignals=schedulePrune(now=>store.pruneSignals(now),60_000,err=>app.log.error({err},'Ошибка очистки сигналов'));
const pruneArchive=schedulePrune(now=>store.prune(now,barDays,panelDays),3600_000,err=>app.log.error({err},'Ошибка очистки архива'));
const ticker=setInterval(()=>{
  const now=Date.now();
  if(mode==='live') {
    void engine.priceAlerts?.retryPending(now).catch(err=>app.log.warn({err},'Ожидают записи ценовые пересечения'));
    pruneSignals.tick(now);
    void engine.formations?.tick(now);
    engine.density?.tick(engine.settings.value,now);
    pruneArchive.tick(now);
  }
  if(maintaining) return;
  maintaining=true;
  maintenance=engine.maintenance(now,mode==='live')
    .catch(err=>app.log.error({err},'Ошибка хранилища')).finally(()=>{maintaining=false;});
},1000).unref();
async function shutdown(reason:unknown=gracefulMarketStop) {
  if(stop.signal.aborted) return;
  stop.abort(reason);
  clearInterval(ticker);
  engine.density?.close();
  await background.catch(()=>{});
  await telegramWork.catch(()=>{});
  await Promise.all([maintenance,pruneSignals.drain(),pruneArchive.drain()]);
  await engine.maintenance(Date.now(),false).catch(()=>{});
  await engine.drainWrites();
  engine.clearOutput();
  await trace?.close();
  await app.close();
  lease.release(true);
  await pools.close();
  app.log.warn({event:'stopped'},'Контур остановлен');
}
lease.on('error',err=>{app.log.error({err},'Потеря блокировки сканера');void shutdown(err);});
process.once('SIGINT',()=>void shutdown());
process.once('SIGTERM',()=>void shutdown());

if(local)watchLocalStop(process.argv.slice(2),()=>void shutdown());

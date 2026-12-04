import {performance,monitorEventLoopDelay} from 'node:perf_hooks';
import {cpus,totalmem,platform,release} from 'node:os';
import {writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import fastifyStatic from '@fastify/static';
import {chromium} from '@playwright/test';
import {createApp} from '../../apps/server/src/api/app.ts';
import {registerOwnerRoutes} from '../../apps/server/src/api/owner.ts';
import {createInstrumentMetrics} from '../../apps/server/src/market/instrument-metrics.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {testDatabase} from './test-database.ts';
import {history,only,trade} from './scaling-fixtures.ts';
import {frameBucket} from '../../packages/contracts/src/time.ts';
import {installPriceAlertServices} from '../../apps/server/src/price-alerts/install.ts';

const {pool,schema}=await testDatabase('browser');
const output=process.env.CLIENT_OUTPUT??'output/scaling-stage1';
const store=new Store(pool);
const settings=await store.updateSettings(1,only('volume'),Date.now());
let engine:Engine;
// Test-only password. No production secrets or sessions used.
const password='stage1-local-synthetic';
const app=createApp({origin:'http://127.0.0.1:4197',ownerHash:await hashPassword(password),secureCookie:false,sessions:store,
  data:{bootstrap:()=>engine.bootstrap(),chart:(...args)=>engine.chart(...args),
    // The test server has no exchange REST adapter. Its fallback is an explicitly
    // synthetic flat current candle at the last injected trade price.
    chartCurrent:async(id,frame)=>{
      const bar=(await engine.chart(id,undefined,1)).bars.at(-1),asOf=Date.now();
      if(!bar)return null;
      return {bars:[{...bar,openAt:frameBucket(asOf,frame),open:bar.close,high:bar.close,low:bar.close,final:false}],asOf};
    },
    chartArchive:(id,before,limit,view)=>engine.chart(id,before,limit,{days:30,...view}),
    feed:(...args)=>store.feed(...args),feedCursor:()=>store.feedCursor()}});
engine=new Engine(store,settings!,app);
await installPriceAlertServices(app,engine,pool);
registerOwnerRoutes(app,store,engine,createInstrumentMetrics(store));
engine.status('binance',{state:'live',at:Date.now(),active:1,selected:1,ready:1,reason:'Synthetic benchmark'});
await app.register(fastifyStatic,{root:resolve(process.env.CLIENT_WEB_ROOT??'.pg/scaling-stage1-web')});
const loop=monitorEventLoopDelay({resolution:10});
const samples:{index:number;inputToCommitMs:number;commitToVisibleUpperMs:number;inputToVisibleUpperMs:number}[]=[];
const failures:{index:number;error:string}[]=[],browserErrors:string[]=[];
const httpErrors:{status:number;url:string}[]=[];
let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
let commitDone=0,inputAt=0;
const commit=store.commit.bind(store);
store.commit=async(...args)=>{const result=await commit(...args);if(result) commitDone=performance.now();return result;};
try {
  await app.listen({host:'127.0.0.1',port:4197});await engine.recover();
  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL??'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  let measuring=false;
  page.on('response',response=>{if(measuring&&response.status()>=400) httpErrors.push({status:response.status(),url:response.url()});});
  page.on('pageerror',error=>browserErrors.push(error.message));
  await page.goto('http://127.0.0.1:4197');
  await page.getByLabel('Пароль владельца').fill(password);
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await page.getByRole('heading',{name:'Сигналов пока нет'}).waitFor();
  measuring=true;
  const cpu=process.cpuUsage(),started=performance.now(),rssStart=process.memoryUsage().rss;
  loop.enable();
  for(let index=0;index<60;index++) {
    const symbol='BENCH'+String(index).padStart(3,'0')+'USDT',id='binance:usdt-perp:'+symbol;
    const now=Date.now(),openAt=Math.floor(now/180000)*180000;
    engine.seed(id,history(openAt),openAt);
    const event={...trade(0,'100','400000'),instrumentId:id,eventAt:now,receivedAt:now,receivedMono:performance.now()};
    inputAt=performance.now();commitDone=0;
    try {
      await engine.observe(event);
      if(!commitDone) throw Error('No commit');
      await page.getByTestId('signal-card').filter({hasText:symbol}).locator('.evidence').waitFor({state:'visible',timeout:5000});
      // Round trip includes two animation frames and automation overhead: an upper bound,
      // not a clock-synchronised measurement of the actual first painted pixel.
      await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
      const visible=performance.now();
      samples.push({index,inputToCommitMs:commitDone-inputAt,commitToVisibleUpperMs:visible-commitDone,inputToVisibleUpperMs:visible-inputAt});
    } catch(error) {failures.push({index,error:String(error)});}
  }
  const elapsedMs=performance.now()-started,cpuUsage=process.cpuUsage(cpu);
  loop.disable();
  const summary=(key:keyof Omit<(typeof samples)[number],'index'>)=>{
    const sorted=samples.map(s=>s[key]).sort((a,b)=>a-b);
    const quantile=(q:number)=>sorted.length?sorted[Math.ceil(q*sorted.length)-1]:null;
    return {samples:sorted.length,p50:quantile(.5),p95:quantile(.95),p99:quantile(.99),max:sorted.at(-1)??null};
  };
  await mkdir(output,{recursive:true});
  await page.screenshot({path:resolve(output,'one-client.png'),fullPage:true});
  const report={measuredAt:new Date().toISOString(),revision:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
    synthetic:true,externalExchangeRequests:0,clients:1,accountModel:'existing single owner',schema,
    browser:browser.version(),viewport:{width:1440,height:1000},node:process.version,
    hardware:{platform:platform(),release:release(),cpu:cpus()[0]?.model,logicalCpus:cpus().length,totalMemoryBytes:totalmem()},
    postgres:(await pool.query('SHOW server_version')).rows[0].server_version,
    attempts:60,successes:samples.length,failures,browserErrors,httpErrors,elapsedMs,cpuUsage,rssStartBytes:rssStart,rssEndBytes:process.memoryUsage().rss,
    eventLoopP95Ms:loop.percentile(95)/1e6,
    inputToCommitMs:summary('inputToCommitMs'),commitToVisibleUpperMs:summary('commitToVisibleUpperMs'),
    inputToVisibleUpperMs:summary('inputToVisibleUpperMs'),engineMetrics:engine.metrics.snapshot(),samples};
  await writeFile(resolve(output,'one-client.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({successes:report.successes,failures,browserErrors,inputToCommitMs:report.inputToCommitMs,
    commitToVisibleUpperMs:report.commitToVisibleUpperMs}));
  if(failures.length||browserErrors.length||httpErrors.length) process.exitCode=1;
} finally {loop.disable();await browser?.close();engine.clearOutput();await app.close();await pool.end();}

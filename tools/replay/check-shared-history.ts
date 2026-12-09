import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {WebSocket} from 'ws';
import {runReplay} from './run.ts';
import {chromium} from '@playwright/test';
import staticFiles from '@fastify/static';
import {createApp} from '../../apps/server/src/api/app.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import * as historySources from '../../apps/server/src/market/chart-history.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../packages/contracts/src/time.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';
import {testDatabase} from './test-database.ts';

const label=process.argv[2]??'control',out=resolve(process.env.CHART_CHECK_OUTPUT??'output/shared-history',label);
await mkdir(out,{recursive:true});
const {pool,schema}=await testDatabase('chart_history');
const store=new Store(pool),origin='http://127.0.0.1:4217',password='isolated-chart-check';
const realNow=Date.now;
let now=1796680800000+23000;
Date.now=()=>now;
let calls=0,received=0,sourceBytes=0,sql=0;
let sourceDelay=2;
const query=pool.query.bind(pool);
// Diagnostic accounting, never installed in the application.
pool.query=((...args:unknown[])=>{sql++;return (query as Function)(...args);}) as typeof pool.query;
const make=(openAt:number,frame:ChartFrame):Bar=>({openAt,open:'100',high:'104',low:'99',close:String(100+openAt/frameMs(frame)%3),
  turnover:'2000',final:openAt+frameMs(frame)<=now,quality:'complete',revision:0});
const source:import('../../apps/server/src/market/chart-history.ts').NativeChartSource=async(_id,before,limit,frame)=>{
  calls++;received+=limit;
  await new Promise(r=>setTimeout(r,sourceDelay));
  const bars=Array.from({length:limit},(_,i)=>make(before-(limit-i)*frameMs(frame),frame));
  sourceBytes+=Buffer.byteLength(JSON.stringify(bars));return bars;
};
const factory=historySources.sharedNativeRequests??historySources.queueNativeRequests;
let native=factory(source);
let engine:Engine;
const app=createApp({origin,ownerHash:await hashPassword(password),secureCookie:false,sessions:store,
  data:{bootstrap:()=>engine.bootstrap(),chart:(...args)=>engine.chart(...args),
    chartArchive:(id,before,limit,view)=>engine.chart(id,before,limit,{days:30,native,...view}),
    feed:(...args)=>store.feed(...args),feedCursor:()=>store.feedCursor()}});
const serializationStart=new WeakMap<object,number>(),serializationMs:number[]=[];
let responseBytes=0;
app.addHook('preSerialization',async(request,_reply,payload)=>{if(request.url.startsWith('/api/chart?'))serializationStart.set(request,performance.now());return payload;});
app.addHook('onSend',async(request,reply,payload)=>{
  const start=serializationStart.get(request);
  if(start!==undefined){serializationMs.push(performance.now()-start);if(typeof payload==='string'||Buffer.isBuffer(payload))responseBytes+=Buffer.byteLength(payload);}
  return payload;
});
let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
try {
  engine=new Engine(store,await store.currentSettings(),app);
  for(const exchange of ['binance','bybit'] as const)await store.saveInstruments(exchange,[{id:exchange+':usdt-perp:BTCUSDT',exchange,symbol:'BTCUSDT',base:'BTC',
    tickSize:'0.01',qtyStep:'0.01',price:'100',turnover24h:'1000000',updatedAt:now}]);
  await store.savePanels(new Map([['binance:usdt-perp:BTCUSDT|oi',{time:now-60000,base:'1000',quote:'100000',mark:'100',markAt:now-60000}]]),
    new Map([['binance:usdt-perp:BTCUSDT|liq',{time:now-60000,long:'50',short:'20'}]]));
  await app.register(staticFiles,{root:resolve(process.env.CHART_CHECK_WEB??'.pg/shared-history-web')});
  await app.listen({host:'127.0.0.1',port:4217});
  browser=await chromium.launch({channel:'msedge',headless:true});
  const context=await browser.newContext();
  const login=await context.request.post(origin+'/api/login',{headers:{origin},data:{password}});assert.equal(login.status(),200);
  const page=await context.newPage();await page.goto(origin);await page.waitForLoadState('networkidle');
  await page.screenshot({path:resolve(out,'browser.png')});
  const frames:ChartFrame[]=['1m','5m','15m','1h'];
  const rows:unknown[]=[];
  async function wave(name:string,count:number,spacing:number,alternating=false,event=false) {
    native=factory(source);
    const startNow=now+120000;
    const start={calls,received,sourceBytes,sql,responseBytes,serialized:serializationMs.length},latencies:number[]=[],digests:string[]=[];
    const cpu=process.cpuUsage(),memory=process.memoryUsage();
    for(let i=0;i<count;i++) {
      now=startNow+i*spacing;
      const startAt=performance.now();
      const results=await page.evaluate(async({frames,limit,at})=>Promise.all(frames.map(async frame=>{
        const q=new URLSearchParams({instrumentId:'binance:usdt-perp:BTCUSDT',archive:'1',frame,limit:String(limit),days:'30'});
        if(at)q.set('at',String(at));
        const response=await fetch('/api/chart?'+q);if(!response.ok)throw Error(String(response.status));return response.json();
      })),{frames,limit:alternating?(i%2?100:500):250,at:event?startNow:undefined});
      latencies.push(performance.now()-startAt);
      for(const chart of results)assert.equal(chart.bars.length,alternating?(i%2?100:500):250);
      digests.push(createHash('sha256').update(JSON.stringify(results.map(({history,...chart})=>({...chart,history:{nextBefore:history.nextBefore,unavailable:history.unavailable}})))).digest('hex'));
    }
    rows.push({name,count,spacing,alternating,event,calls:calls-start.calls,bars:received-start.received,sourceBytes:sourceBytes-start.sourceBytes,
      sql:sql-start.sql,responseBytes:responseBytes-start.responseBytes,serializationP95:serializationMs.slice(start.serialized).sort((a,b)=>a-b)[Math.floor((serializationMs.length-start.serialized)*.95)],cache:native.stats?.(),publicReads:store.chartReadStats,p95:latencies.sort((a,b)=>a-b)[Math.floor(latencies.length*.95)],cpu:process.cpuUsage(cpu),memoryBefore:memory,memoryAfter:process.memoryUsage(),digests});
  }
  if(!['concurrent','cold'].includes(process.env.CHART_CHECK_WAVES??'')) {
    await wave('live250',100,600);
    await wave('alternating500_100',100,600,true);
    await wave('event250',20,3600,false,true);
  }
  native=factory(source);
  const concurrentStart={calls,received,sql},publicStart={builds:store.chartReadStats?.builds??0,joins:store.chartReadStats?.joins??0};
  const concurrentAt=now-3600000,started=performance.now();
  const cookies=await context.cookies();
  const ws=new WebSocket(origin.replace('http','ws')+'/ws',{origin,headers:{cookie:cookies.map(v=>v.name+'='+v.value).join('; ')}});
  await new Promise<void>((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  let publishedAt=0;
  const publish=app.publishSignal;
  app.publishSignal=signal=>{publishedAt=performance.now();publish(signal);};
  const delivered=new Promise<number>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Replay signal was not delivered')),10000);
    ws.on('message',raw=>{const message=JSON.parse(String(raw));if(message.type==='signal.created'){clearTimeout(timer);resolve(performance.now()-publishedAt);}});
  });
  ws.send(JSON.stringify({type:'feed.subscribe',afterSeq:0}));
  const opening=Promise.all(Array.from({length:16},()=>Promise.all(frames.map(async frame=>{
    const q=new URLSearchParams({instrumentId:'binance:usdt-perp:BTCUSDT',archive:'1',frame,limit:'250',at:String(concurrentAt)});
    const res=await context.request.get(origin+'/api/chart?'+q);assert.equal(res.status(),200);return res.json();
  }))));
  await runReplay(engine,{symbol:'FLOWUSDT',startAt:Math.floor(now/180000)*180000-180000,speed:Infinity});
  const signalDeliveryMs=await delivered;
  const answers=await opening;ws.close();
  assert(answers.every(v=>JSON.stringify(v)===JSON.stringify(answers[0])));
  rows.push({name:'concurrent16x4',calls:calls-concurrentStart.calls,bars:received-concurrentStart.received,sql:sql-concurrentStart.sql,
    signalDeliveryMs,elapsedMs:performance.now()-started,publicBuilds:(store.chartReadStats?.builds??0)-publicStart.builds,publicJoins:(store.chartReadStats?.joins??0)-publicStart.joins,cache:native.stats?.()});
  if(process.env.CHART_CHECK_WAVES==='cold') {
    await store.saveInstruments('binance',['BTCUSDT',...Array.from({length:10},(_,i)=>'COLD'+i+'USDT')].map(symbol=>({
      id:'binance:usdt-perp:'+symbol,exchange:'binance',symbol,base:symbol.slice(0,-4),tickSize:'0.01',qtyStep:'0.01',price:'100',turnover24h:'1000000',updatedAt:now})));
    native=factory(source);sourceDelay=1000;
    const from={calls,received},coldStart=performance.now();
    const windows=Array.from({length:40},(_,i)=>({id:'binance:usdt-perp:COLD'+Math.floor(i/4)+'USDT',frame:frames[i%4]}));
    windows.push({id:'bybit:usdt-perp:BTCUSDT',frame:'1m'});
    const cold=await Promise.all(windows.map(async({id,frame})=>{
      const res=await context.request.get(origin+'/api/chart?'+new URLSearchParams({instrumentId:id,archive:'1',frame,limit:'250'}));
      const chart=await res.json();return {id,unavailable:chart.history?.unavailable??false,count:chart.bars.length};
    }));
    rows.push({name:'40 cold Binance plus Bybit',elapsedMs:performance.now()-coldStart,calls:calls-from.calls,bars:received-from.received,
      results:cold,cache:native.stats?.()});
  }
  assert.equal((await context.request.get(origin+'/api/chart?instrumentId=binance:usdt-perp:BTCUSDT')).headers()['cache-control'],'no-store');
  const anonymous=await browser.newContext();assert.equal((await anonymous.request.get(origin+'/api/chart?instrumentId=binance:usdt-perp:BTCUSDT')).status(),401);await anonymous.close();
  const transfer=await context.request.get(origin+'/api/chart?'+new URLSearchParams({instrumentId:'binance:usdt-perp:BTCUSDT',archive:'1',frame:'5m',limit:'250',at:String(concurrentAt)}),{headers:{'accept-encoding':'gzip'}});
  const http={acceptEncoding:'gzip',contentEncoding:transfer.headers()['content-encoding']??'identity',bodyBytes:(await transfer.body()).length};
  await writeFile(resolve(out,'results.json'),JSON.stringify({label,schema,source:'deterministic full pages; no external exchange',clock:'virtual 600ms, real HTTP/browser/SQL',http,rows},null,2));
  console.log(JSON.stringify({label,schema,rows:rows.map(({digests,...row}:any)=>row)}));
} finally {Date.now=realNow;await browser?.close();engine!?.clearOutput();await app.close();await pool.end();}

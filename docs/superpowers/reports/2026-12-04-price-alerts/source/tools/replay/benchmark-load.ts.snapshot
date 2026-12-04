import {fork} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import {cpus,totalmem,platform,release} from 'node:os';
import WebSocket from 'ws';
import {chromium} from '@playwright/test';
import type {ServerMessage} from '../../packages/contracts/src/wire.ts';

const output=process.env.LOAD_OUTPUT??'output/scaling-load';await mkdir(output,{recursive:true});
const counts=(process.env.LOAD_COUNTS??'1,16,50,100,150,300').split(',').map(Number);
const marketRate=Number(process.env.LOAD_MARKET_RATE??1000),durationMs=Number(process.env.LOAD_DURATION_MS??12000);
if(counts.some(n=>!Number.isInteger(n)||n<1||n>600)) throw Error('Counts must be 1..600');
if(!(marketRate>0&&marketRate<=10000&&durationMs>=1000&&durationMs<=300000))throw Error('Invalid bounded market load');
function summary(values:number[]) {
  const sorted=[...values].sort((a,b)=>a-b),q=(p:number)=>sorted.length?sorted[Math.ceil(p*sorted.length)-1]:null;
  return {samples:sorted.length,p50:q(.5),p95:q(.95),p99:q(.99),max:sorted.at(-1)??null};
}
async function until(test:()=>boolean,timeout=15000) {
  const deadline=performance.now()+timeout;
  while(!test()) {if(performance.now()>deadline)throw Error('Load-client timeout');await sleep(20);}
}
async function server(cap:number) {
  const child=fork(fileURLToPath(new URL('./load-server.ts',import.meta.url)),[],{
    env:{...process.env,LOAD_CONNECTION_LIMIT:String(cap)},stdio:['ignore','pipe','pipe','ipc']});
  let next=0;const pending=new Map<number,{resolve:(r:any)=>void;reject:(e:Error)=>void}>();
  let fatal='';child.stderr?.on('data',data=>{fatal+=data.toString();});
  const ready=new Promise<any>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Load server start timeout: '+fatal)),60000);
    child.on('message',(message:any)=>{
      if(message.ready) {clearTimeout(timer);resolve(message);return;}
      const task=pending.get(message.request);if(!task)return;pending.delete(message.request);
      if(message.error)task.reject(Error(message.error));else task.resolve(message.result);
    });
    child.once('exit',code=>{clearTimeout(timer);if(code)reject(Error('Load server exited '+code+': '+fatal));
      for(const task of pending.values())task.reject(Error('Load server exited: '+fatal));pending.clear();});
    child.once('error',error=>{clearTimeout(timer);reject(error);});
  });
  let info:any;
  try {info=await ready;} catch(error) {
    // Terminate only the child created above, never any existing application.
    if(child.exitCode===null) {const ended=once(child,'exit');child.kill();await ended;}
    throw error;
  }
  function request(kind:string,arg:unknown={}) {
    return new Promise<any>((resolve,reject)=>{const request=next++;pending.set(request,{resolve,reject});child.send({request,kind,arg});});
  }
  return {info,request,async close(){try{await request('shutdown');}finally{child.disconnect();await once(child,'exit');}}};
}
type Client={socket?:WebSocket;cookie:string;ids:string[];seq:number;bytes:number;patches:number;duplicates:number;
  received:Map<string,bigint>;unexpectedCloses:number;closing:boolean};
async function connect(origin:string,client:Client) {
  const before=performance.now();
  await new Promise<void>((resolve,reject)=>{
    const ws=new WebSocket(origin.replace('http:','ws:')+'/ws',{origin,headers:{cookie:client.cookie}});
    client.socket=ws;client.closing=false;let ready=false;const snapshots=new Set<string>();
    const timer=setTimeout(()=>{ws.terminate();reject(Error('WS subscribe timeout'));},15000);
    const fail=(e:Error)=>{clearTimeout(timer);reject(e);};
    ws.on('error',fail);
    ws.on('unexpected-response',(_req,response)=>{response.resume();ws.terminate();fail(Error('HTTP '+response.statusCode));});
    ws.on('open',()=>{
      ws.send(JSON.stringify({type:'feed.subscribe',afterSeq:client.seq}));
      ws.send(JSON.stringify({type:'chart.subscribe',ids:client.ids,generation:0}));
    });
    ws.on('close',()=>{if(!client.closing)client.unexpectedCloses++;});
    ws.on('message',raw=>{
      client.bytes+=Buffer.byteLength(raw.toString());
      const received=process.hrtime.bigint(),m=JSON.parse(raw.toString()) as ServerMessage;
      if(m.type==='feed.ready')ready=true;
      if(m.type==='chart.snapshot')snapshots.add(m.chart.instrumentId);
      if(m.type==='chart.patch')client.patches++;
      if(m.type==='signal.created') {
        if(client.received.has(m.signal.id))client.duplicates++;
        else client.received.set(m.signal.id,received);
        client.seq=Math.max(client.seq,m.signal.seq);
      }
      if(ready&&snapshots.size===client.ids.length){clearTimeout(timer);resolve();}
    });
  });
  return performance.now()-before;
}
async function closeClient(client:Client) {
  if(!client.socket||client.socket.readyState===WebSocket.CLOSED)return;
  client.closing=true;const closed=once(client.socket,'close');client.socket.close();await closed;
}
async function workers<T>(items:T[],concurrency:number,run:(item:T,index:number)=>Promise<void>) {
  let cursor=0;
  await Promise.all(Array.from({length:Math.min(concurrency,items.length)},async()=>{
    while(cursor<items.length){const index=cursor++;await run(items[index],index);}
  }));
}
const reports:any[]=[];
// First demonstrate the actual unchanged admission guard with 17 separate sessions.
{
  const s=await server(16);const clients:Client[]=[];
  try {
    const {cookies}=await s.request('sessions',{count:17}) as {cookies:string[]};
    const attempts:{index:number;accepted:boolean;error?:string}[]=[];
    for(let i=0;i<17;i++) {
      const c:Client={cookie:cookies[i],ids:s.info.ids.slice(0,9),seq:0,bytes:0,patches:0,duplicates:0,received:new Map(),unexpectedCloses:0,closing:false};clients.push(c);
      try{await connect(s.info.origin,c);attempts.push({index:i,accepted:true});}
      catch(error){attempts.push({index:i,accepted:false,error:String(error)});}
    }
    const report={kind:'unchanged-production-guard',...s.info,rules:undefined,attempts};
    if(attempts.filter(x=>x.accepted).length!==16||!attempts[16].error?.includes('503'))throw Error('Unexpected unchanged guard result');
    await writeFile(output+'/guard.json',JSON.stringify(report,null,2)+'\n');
    console.log('Unchanged code: 16 accepted, connection 17 rejected with HTTP 503');
  }finally{await Promise.all(clients.map(closeClient));await s.close();}
}
for(const count of counts) {
  const s=await server(1024),clients:Client[]=[];
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  const failures:string[]=[],httpErrors:string[]=[],pageErrors:string[]=[];
  try {
    const {cookies}=await s.request('sessions',{count}) as {cookies:string[]};const connects:number[]=[],bootstrapMs:number[]=[];
    const setup=performance.now();
    await workers(cookies,8,async(cookie,index)=>{
      const before=performance.now(),response=await fetch(s.info.origin+'/api/bootstrap',{headers:{cookie}});
      if(!response.ok)throw Error('Bootstrap HTTP '+response.status);await response.arrayBuffer();bootstrapMs.push(performance.now()-before);
      const group=index%9;
      const client:Client={cookie,ids:s.info.ids.slice(group*9,group*9+9),seq:0,bytes:0,patches:0,duplicates:0,received:new Map(),unexpectedCloses:0,closing:false};
      clients.push(client);connects.push(await connect(s.info.origin,client));
    });
    const setupMs=performance.now()-setup;
    let page:Awaited<ReturnType<Awaited<ReturnType<typeof chromium.launch>>['newPage']>>|undefined;
    if(process.env.LOAD_BROWSER!=='0'&&count===Math.max(...counts)) {
      browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL??'msedge',headless:true});
      page=await browser.newPage({viewport:{width:1440,height:1000}});
      page.on('pageerror',error=>pageErrors.push(error.message));
      let measureHttp=false;
      page.on('response',r=>{if(measureHttp&&r.status()>=400)httpErrors.push(r.status()+' '+r.url());});
      await page.goto(s.info.origin);
      await page.getByLabel('Пароль владельца').fill('stage1-local-synthetic');
      await page.getByRole('button',{name:'Войти',exact:true}).click();
      await page.getByRole('heading',{name:'Сигналов пока нет'}).waitFor();measureHttp=true;
    }
    const bytesBefore=clients.reduce((sum,c)=>sum+c.bytes,0);
    await s.request('reset');
    const marketPromise=s.request('market',{rate:marketRate,durationMs});
    const signalTimes:{id:string;commitNs:string;inputNs:string;symbol:string}[]=[],visibleMs:number[]=[];
    for(let i=0;i<30;i++) {
      const signal=await s.request('signal');signalTimes.push(signal);
      if(page) {
        await page.getByTestId('signal-card').filter({hasText:signal.symbol}).locator('.evidence').waitFor({state:'visible',timeout:5000});
        await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
        visibleMs.push(Number(process.hrtime.bigint()-BigInt(signal.commitNs))/1e6);
      }
    }
    const market=await marketPromise;
    await until(()=>clients.every(c=>c.received.size===signalTimes.length));
    const steadyStats=await s.request('stats');
    const delivery:number[]=[],missing:{client:number;id:string}[]=[];
    for(const [index,c] of clients.entries())for(const signal of signalTimes){
      const time=c.received.get(signal.id);
      if(time===undefined)missing.push({client:index,id:signal.id});else delivery.push(Number(time-BigInt(signal.commitNs))/1e6);
    }
    const steadyPayloadBytes=clients.reduce((sum,c)=>sum+c.bytes,0)-bytesBefore;
    if(page)await page.screenshot({path:output+'/browser-under-load.png',fullPage:true});
    // The real-browser live-delivery phase ends here. The following history and
    // reconnect phases use protocol clients, without exchange REST fallback.
    await browser?.close();browser=undefined;
    // Warm DB history; 9 chart reads per simulated client, bounded 64 HTTP workers.
    await s.request('reset');
    const historyStart=performance.now(),historyTimes:number[]=[],historyFailures:string[]=[],done=Array(count).fill(0),nineChartsMs:number[]=[];
    let historyBytes=0;
    const requests=clients.flatMap((c,index)=>c.ids.map(id=>({cookie:c.cookie,id,index})));
    await workers(requests,64,async request=>{
      const before=performance.now();
      try {
        const response=await fetch(s.info.origin+'/api/chart?archive=1&frame=3m&limit=200&instrumentId='+encodeURIComponent(request.id),
          {headers:{cookie:request.cookie},signal:AbortSignal.timeout(15000)});
        const body=await response.text();historyBytes+=Buffer.byteLength(body);
        if(!response.ok)throw Error('HTTP '+response.status);
        const chart=JSON.parse(body);if(!chart.bars?.length)throw Error('Empty chart');
        historyTimes.push(performance.now()-before);
      }catch(error){historyFailures.push(String(error));}
      if(++done[request.index]===9)nineChartsMs.push(performance.now()-historyStart);
    });
    const historyResult={requests:requests.length,successes:historyTimes.length,failures:historyFailures,
      elapsedMs:performance.now()-historyStart,payloadBytes:historyBytes,requestMs:summary(historyTimes),nineChartsUpperMs:summary(nineChartsMs),
      stats:await s.request('stats'),concurrency:64};
    // Close all and reconnect with the last cursor; no intentional replay duplicates.
    const reconnectStart=performance.now();await Promise.all(clients.map(closeClient));await sleep(100);
    const reconnects:number[]=[];
    await workers(clients,32,async c=>{reconnects.push(await connect(s.info.origin,c));});
    const duplicates=clients.reduce((sum,c)=>sum+c.duplicates,0),unexpectedCloses=clients.reduce((sum,c)=>sum+c.unexpectedCloses,0);
    const report={count,realBrowserClients:page?1:0,diagnosticCap:1024,productionCap:16,marketModel:'one shared profile, synthetic trade/OI; no user-specific calculations',
      schema:s.info.schema,originalApiSha256:s.info.originalApiSha256,marketInstruments:s.info.ids.length,historyBars:200,
      targetMarketRate:marketRate,targetMarketDurationMs:durationMs,chartsPerSocket:9,subscriptionGroups:9,
      setupMs,bootstrapMs:summary(bootstrapMs),subscribeMs:summary(connects),market,steadyStats,steadyPayloadBytes,
      approximateSteadyPayloadMbps:steadyPayloadBytes*8/steadyStats.elapsedMs/1000,
      signals:{committed:signalTimes.length,expectedDeliveries:count*signalTimes.length,receivedDeliveries:delivery.length,
        missing,duplicates,unexpectedCloses,commitToSocketMs:summary(delivery),rawCommitToSocketMs:delivery},
      browserCommitToVisibleUpperMs:summary(visibleMs),browserRawUpperMs:visibleMs,httpErrors,pageErrors,
      history:historyResult,reconnect:{elapsedMs:performance.now()-reconnectStart,subscribeMs:summary(reconnects)},failures};
    if(missing.length||duplicates||unexpectedCloses||historyFailures.length||httpErrors.length||pageErrors.length)failures.push('Delivery, history or browser validation failed');
    reports.push(report);await writeFile(output+`/clients-${count}.json`,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({clients:count,deliveryP95:report.signals.commitToSocketMs.p95,cpu:steadyStats.cpuOneCorePercent,
      rssMB:steadyStats.rssPeakBytes/1048576,historyP95:historyResult.requestMs.p95,failures}));
  }catch(error){failures.push(String(error));reports.push({count,failures});await writeFile(output+`/clients-${count}-failed.json`,JSON.stringify({count,failures},null,2));}
  finally{await browser?.close();await Promise.all(clients.map(closeClient));await s.close();}
}
await writeFile(output+'/summary.json',JSON.stringify({measuredAt:new Date().toISOString(),node:process.version,
  hardware:{cpu:cpus()[0]?.model,logicalCpus:cpus().length,totalMemoryBytes:totalmem(),platform:platform(),release:release()},
  counts,reports},null,2)+'\n');
if(reports.some(r=>r.failures.length))process.exitCode=1;

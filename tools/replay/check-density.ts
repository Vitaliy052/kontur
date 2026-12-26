import {once} from 'node:events';
import {Worker} from 'node:worker_threads';
import {WebSocketServer,type WebSocket} from 'ws';
import {strict as assert} from 'node:assert';
import {densityDefaults} from '../../packages/contracts/src/density.ts';
import type {BookReport,Report,Snapshot,Target} from '../../apps/server/src/market/density/book.ts';

// Synthetic Binance depth only. No account, external requests or stored settings.
const server=new WebSocketServer({host:'127.0.0.1',port:0});
await once(server,'listening');
const address=server.address();
assert(address&&typeof address!=='string');
const count=150;
const targets:Target[]=Array.from({length:count},(_,i)=>({symbol:'T'+i+'USDT',tick:.01,
  flow:{bid:100000,ask:100000,fills:[]},reach:{rangePct:1,natr5m:1,maxDistance:1}}));
const rows=(sign:number):Snapshot['bids']=>Array.from({length:500},(_,i)=>[
  (100+sign*(i+1)*.01).toFixed(2),i===40?'4000':'5',
]);
const bids=rows(-1),asks=rows(1),single=rows(1);
single[40][1]='5';
const subscriptions=new Map<string,WebSocket>();
const seq=new Map<string,number>();
server.on('connection',socket=>{
  socket.on('message',raw=>{
    const {method,params}=JSON.parse(raw.toString()) as {method:string;params:string[]};
    for(const param of params){
      const symbol=param.split('@')[0].toUpperCase();
      if(method==='SUBSCRIBE')subscriptions.set(symbol,socket);
      else subscriptions.delete(symbol);
    }
  });
  socket.on('close',()=>{
    for(const [s,owner] of subscriptions)if(owner===socket)subscriptions.delete(s);
  });
});
const worker=new Worker(new URL('../../apps/server/src/market/density/worker.ts',import.meta.url),
  {workerData:{url:'ws://127.0.0.1:'+address.port},execArgv:[]});
const config={...densityDefaults,ageSec:2,minScore:0};
const update=()=>worker.postMessage({kind:'targets',targets,config});
const tick=setInterval(update,1000);
const frames=setInterval(()=>{
  const E=Date.now();
  for(const [s,ws] of subscriptions){
    if(ws.readyState!==ws.OPEN)continue;
    const pu=seq.get(s)??0,u=pu+1;
    seq.set(s,u);
    ws.send(JSON.stringify({data:{s,E,U:u,u,pu,b:[['99.90',String(u%30+1)]],a:[['100.10',String(u%30+1)]]}}));
  }
},250);
const finished=Promise.withResolvers<void>();
const timeout=setTimeout(()=>finished.reject(Error('150 books did not recover within 90 seconds')),90000);
let baseline:BookReport|undefined,interrupted=false,minimum=count;
const start=Date.now();
try{
  worker.on('error',finished.reject);
  worker.on('message',(event:Report)=>{
    if(event.kind==='read'){
      const mirrored=Number(event.symbol.slice(1,-4))%2===0;
      worker.postMessage({...event,kind:'snapshot',data:{lastUpdateId:seq.get(event.symbol),bids,asks:mirrored?asks:single}});
    }
    if(event.kind!=='report')return;
    const r=event.data;
    const complete=r.ready.length===count&&r.levels.length===75&&r.hidden.filter(l=>l.reason==='mirror').length===150;
    if(!baseline){
      if(complete){
        baseline=r;
        console.log('Synchronized',r.ready.length,'books in',r.asOf-start,'ms');
      }
      return;
    }
    if(!interrupted){
      if(!complete){finished.reject(Error('Unexpected loss of coverage during steady load'));return;}
      if(r.asOf-baseline.asOf<15000)return;
      const elapsed=r.asOf-baseline.asOf;
      console.log(JSON.stringify({synthetic:true,elapsedMs:elapsed,streams:r.health!.open,
        framesPerSec:Math.round((r.health!.messages-baseline.health!.messages)*1000/elapsed),
        workerCpuPctOfOneCore:+((r.health!.threadCpuUs-baseline.health!.threadCpuUs)/elapsed/10).toFixed(1),
        processRssMiB:Math.round(process.memoryUsage.rss()/1048576),levels:r.levels.length,mirrors:r.hidden.length}));
      interrupted=true;
      subscriptions.get('T0USDT')?.terminate();
      return;
    }
    minimum=Math.min(minimum,r.ready.length);
    if(complete&&minimum<count){
      console.log('Minimum coverage after losing one stream',minimum,'recovered',r.ready.length,'gaps',r.health!.gaps);
      if(minimum!==125||r.health!.gaps!==0)finished.reject(Error('Unexpected impact of a single disconnect'));
      else finished.resolve();
    }
  });
  update();
  await finished.promise;
}finally{
  clearTimeout(timeout);clearInterval(tick);clearInterval(frames);
  await worker.terminate();
  for(const socket of server.clients)socket.terminate();
  server.close();
}

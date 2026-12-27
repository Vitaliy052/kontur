import {once} from 'node:events';
import {Worker} from 'node:worker_threads';
import {WebSocketServer,type WebSocket} from 'ws';
import {expect,test} from 'vitest';
import {densityDefaults} from '../../packages/contracts/src/density.ts';
import type {BookReport,Report,Snapshot} from '../../apps/server/src/market/density/book.ts';

test('a disconnect invalidates only its own books and preserves confirmed levels on the other stream',async()=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Missing local address');
  const stream=new Map<string,WebSocket>();
  server.on('connection',socket=>socket.on('message',raw=>{
    const {method,params}=JSON.parse(raw.toString());
    if(method!=='SUBSCRIBE')return;
    for(const param of params){
      const s=param.split('@')[0].toUpperCase();
      stream.set(s,socket);
      socket.send(JSON.stringify({data:{s,E:Date.now(),U:1,u:1,pu:0,b:[],a:[]}}));
    }
  }));
  const rows=(ask:boolean)=>Array.from({length:11},(_,i):[string,string]=>[String(ask?101+i:100-i),i===0&&!ask?'3000':'1']);
  const data:Snapshot={lastUpdateId:1,bids:rows(false),asks:rows(true)};
  const targets=Array.from({length:26},(_,i)=>({symbol:'T'+i+'USDT',tick:1,flow:{bid:0,ask:0,fills:[]},
    reach:{rangePct:1,natr5m:1,maxDistance:i===2?.1:1}}));
  const worker=new Worker(new URL('../../apps/server/src/market/density/worker.ts',import.meta.url),
    {workerData:{url:'ws://127.0.0.1:'+address.port,sampleUntil:Date.now()+15000},execArgv:[]});
  try{
    await new Promise<void>((resolve,reject)=>{
      let kept:string|undefined,delayed=false;
      worker.on('error',reject);
      worker.on('message',(event:Report)=>{
        if(event.kind==='read')worker.postMessage({...event,kind:'snapshot',data});
        if(event.kind==='report')check(event.data);
      });
      function check(r:BookReport){
        try{
          if(!kept){
            if(!r.ready.includes('T0USDT')||!r.ready.includes('T1USDT')||!r.ready.includes('T2USDT'))return;
            expect(r.health?.open).toBe(2);
            expect(r.hidden).toContainEqual(expect.objectContaining({instrument:'binance:usdt-perp:T2USDT',reason:'distance'}));
            kept=r.levels.find(l=>l.instrument.endsWith(':T1USDT'))!.id;
            expect(r.observations).toContainEqual(expect.objectContaining({id:kept,near:expect.any(Number)}));
            // A delayed but contiguous diff must not make an old level look fresh.
            stream.get('T0USDT')!.send(JSON.stringify({data:{
              s:'T0USDT',E:Date.now()-6200,U:2,u:2,pu:1,b:[],a:[],
            }}));
          }else if(!delayed&&!r.ready.includes('T0USDT')){
            expect(r.health?.open).toBe(2);
            expect(r.ready).toContain('T2USDT');
            expect(r.levels.map(l=>l.id)).toContain(kept);
            delayed=true;
            stream.get('T0USDT')!.terminate();
          }else if(r.health?.reconnects){
            expect(r.health.open).toBe(1);
            expect(r.ready).toContain('T1USDT');
            expect(r.ready).not.toContain('T0USDT');
            expect(r.levels.map(l=>l.id)).toContain(kept);
            expect(r.levels.some(l=>l.instrument.endsWith(':T0USDT'))).toBe(false);
            resolve();
          }
        }catch(e){reject(e);}
      }
      worker.postMessage({kind:'targets',targets,config:{...densityDefaults,ageSec:0,minScore:0,approach:.6}});
    });
  }finally{
    await worker.terminate();
    for(const socket of server.clients)socket.terminate();
    server.close();
  }
},12000);

test('recovers one delayed symbol while neighbouring updates remain fresh',async()=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Missing local address');
  const counts=new Map<string,number>(),timers:NodeJS.Timeout[]=[];
  server.on('connection',ws=>{
    const active=new Set<string>();
    const seq=new Map<string,number>();
    ws.on('message',raw=>{
      const {method,params}=JSON.parse(raw.toString());
      for(const param of params){
        const s=param.split('@')[0].toUpperCase();
        if(method==='UNSUBSCRIBE'){active.delete(s);continue;}
        active.add(s);counts.set(s,(counts.get(s)??0)+1);seq.set(s,0);
      }
    });
    timers.push(setInterval(()=>{
      for(const s of active){
        if(ws.readyState!==ws.OPEN)continue;
        const u=(seq.get(s)??0)+1;seq.set(s,u);
        const delayed=s==='AAAUSDT'&&counts.get(s)===1;
        ws.send(JSON.stringify({data:{s,E:Date.now()-(delayed?6500:0),U:u,u,pu:u-1,b:[],a:[]}}));
      }
    },150));
  });
  const targets=['AAAUSDT','BBBUSDT'].map(symbol=>({symbol,tick:1,flow:{bid:0,ask:0,fills:[]}}));
  const rows=(ask:boolean)=>Array.from({length:11},(_,i):[string,string]=>[String(ask?101+i:100-i),'1']);
  const worker=new Worker(new URL('../../apps/server/src/market/density/worker.ts',import.meta.url),
    {workerData:{url:'ws://127.0.0.1:'+address.port},execArgv:[]});
  try{
    await new Promise<void>((resolve,reject)=>{
      worker.on('error',reject);
      worker.on('message',(event:Report)=>{
        if(event.kind==='read')worker.postMessage({...event,kind:'snapshot',data:{lastUpdateId:1,bids:rows(false),asks:rows(true)}});
        if(event.kind==='report'&&event.data.ready.length===2){
          if(event.data.observations!==undefined)reject(Error('Unexpected observations outside sampling'));
          else resolve();
        }
      });
      worker.postMessage({kind:'targets',targets,config:densityDefaults});
    });
    expect(counts.get('AAAUSDT')).toBe(2);expect(counts.get('BBBUSDT')).toBe(1);
  }finally{
    await worker.terminate();
    timers.forEach(clearInterval);
    for(const ws of server.clients)ws.terminate();
    server.close();
  }
},16000);

import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import {z} from 'zod';
import {clientMessage} from '../../../../packages/contracts/src/wire.ts';
import {chartFrames} from '../../../../packages/contracts/src/time.ts';
import {instrumentSchema} from '../../../../packages/contracts/src/market.ts';
import type {ChartFrame} from '../../../../packages/contracts/src/time.ts';
import type {Bar,Exchange,SourceState} from '../../../../packages/contracts/src/market.ts';
import type {Bootstrap,Chart,LiqPoint,OiPoint,ServerMessage,Signal} from '../../../../packages/contracts/src/wire.ts';
import {checkPassword, hashFormat} from '../auth/hash.ts';

import type {PriceAlertEvent} from '../../../../packages/contracts/src/price-alerts.ts';

export type Session = {expiresAt:number; csrf:string};
export type SessionStore = {
  saveSession(hash:string, session:Session):Promise<void>;
  getSession(hash:string):Promise<Session|null>;
  deleteSession(hash:string):Promise<void>;
};
export type AppData = {
  bootstrap():Promise<Bootstrap>;
  chart(id:string,before?:number,limit?:number):Promise<Chart>;
  chartArchive?(id:string,before:number|undefined,limit:number|undefined,view:{frame:ChartFrame;at?:number;panels:boolean;days?:number;signal?:AbortSignal}):Promise<Chart>;
  chartCurrent?(id:string,frame:ChartFrame):Promise<{bars:Bar[];asOf:number}|null>;
  feed(afterSeq:number,limit:number):Promise<Signal[]>;
  feedCursor?():Promise<number>;
};
const sessionKey = 'kontur_session';
const cookieDigest = (token:string) => createHash('sha256').update(token).digest('hex');
const sessionDuration = 12*60*60*1000;
const bodySchema=z.object({password:z.string().min(1).max(512)});

type Peer = {
  token:string; expiresAt:number; subscribed:boolean; catchingUp:boolean;
  early:Signal[]; seq:number; charts:Set<string>; generation:number; timer:NodeJS.Timeout;
  alive:boolean; rate:{at:number;count:number};
};
export function createApp(options:{origin:string;ownerHash:string;secureCookie:boolean;sessions?:SessionStore;data?:AppData;ready?:()=>Promise<void>}) {
  if (!hashFormat.test(options.ownerHash)) throw Error('Некорректный OWNER_PASSWORD_HASH');
  const app=Fastify({bodyLimit:128*1024});
  const wss=new WebSocketServer({noServer:true,maxPayload:8192});
  const peers=new Map<WebSocket,Peer>();
  const upgrades=new Map<string,Set<import('node:stream').Duplex>>();
  const attempts=new Map<string,{at:number;count:number}>();
  let verifying=0;
  void app.register(cookie);
  const getSession = async (token:string|undefined) => {
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    const session=await options.sessions?.getSession(cookieDigest(token));
    return session && session.expiresAt>Date.now() ? session : null;
  };
  function send(ws:WebSocket,message:ServerMessage) {
    if (ws.readyState!==WebSocket.OPEN) return;
    if (ws.bufferedAmount>1024*1024) {
      ws.close(1013,'Resync required');
      return;
    }
    ws.send(JSON.stringify(message));
  }
  function sendSignal(ws:WebSocket, peer:Peer, signal:Signal) {
    if (signal.seq<=peer.seq) return;
    send(ws,{type:'signal.created',signal});
    peer.seq=signal.seq;
  }

  app.addHook('onRequest',async (request,reply) => {
    const path=request.url.split('?')[0];
    if (!path.startsWith('/api/')) return;
    reply.header('Cache-Control','no-store');
    if (path==='/api/login') return;
    const session=await getSession(request.cookies[sessionKey]);
    if (!session) return reply.code(401).send({error:'Требуется вход'});
    if (['POST','PUT','DELETE','PATCH'].includes(request.method)) {
      const csrf=request.headers['x-csrf-token'];
      if (request.headers.origin!==options.origin || typeof csrf!=='string' ||
          Buffer.byteLength(csrf)!==Buffer.byteLength(session.csrf) ||
          !timingSafeEqual(Buffer.from(csrf),Buffer.from(session.csrf))) {
        return reply.code(403).send({error:'Запрос отклонён'});
      }
    }
  });
  app.get('/health',async (_request,reply) => {
    try {await options.ready?.();return {status:'ok'};}
    catch {return reply.code(503).send({status:'unavailable'});}
  });
  app.post('/api/login',async (request,reply) => {
    if (request.headers.origin!==options.origin) return reply.code(403).send({error:'Недопустимый origin'});
    const body=bodySchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({error:'Укажи пароль'});
    const now=Date.now();
    for (const [ip,attempt] of attempts) if (now-attempt.at>60_000) attempts.delete(ip);
    const attempt=attempts.get(request.ip)??{at:now,count:0};
    if (attempt.count>=5 || verifying>=2 || (!attempts.has(request.ip) && attempts.size>=2048)) {
      return reply.code(429).header('Retry-After','60').send({error:'Подожди минуту перед повторным входом'});
    }
    attempt.count++;
    attempts.set(request.ip,attempt);
    verifying++;
    let valid:boolean;
    try { valid=await checkPassword(body.data.password,options.ownerHash); }
    finally { verifying--; }
    if (!valid) return reply.code(401).send({error:'Неверный пароль'});
    if (!options.sessions) return reply.code(503).send({error:'Хранилище недоступно'});
    attempts.delete(request.ip);
    const token=randomBytes(32).toString('hex');
    const session={expiresAt:now+sessionDuration,csrf:randomBytes(32).toString('hex')};
    await options.sessions.saveSession(cookieDigest(token),session);
    return reply.setCookie(sessionKey,token,{path:'/',httpOnly:true,secure:options.secureCookie,sameSite:'strict',maxAge:sessionDuration/1000}).send({csrf:session.csrf});
  });
  app.get('/api/session',async request => ({csrf:(await getSession(request.cookies[sessionKey]))?.csrf}));
  app.post('/api/logout',async (request,reply) => {
    const token=request.cookies[sessionKey]!;
    await options.sessions?.deleteSession(cookieDigest(token));
    for(const socket of upgrades.get(token)??[])socket.destroy();
    for (const [ws,peer] of peers) if (peer.token===token) ws.close(1008,'Session revoked');
    return reply.clearCookie(sessionKey,{path:'/'}).send({ok:true});
  });
  app.get('/api/bootstrap',async (_request,reply) => options.data?.bootstrap()??reply.code(503).send({error:'Сканер запускается'}));

  if(options.data) {
    const data=options.data;
    app.get('/api/chart-current',async(request,reply)=>{
      const query=z.object({instrumentId:instrumentSchema,frame:z.enum(chartFrames)}).safeParse(request.query);
      if(!query.success) return reply.code(400).send({error:'Некорректный инструмент или таймфрейм'});
      const {instrumentId,frame}=query.data;
      try {
        const current=await data.chartCurrent?.(instrumentId,frame);
        if(current?.bars.length) return current;
      } catch{/* The bounded exchange request is retried by the visible chart. */}
      return reply.code(503).send({error:'Свежие свечи временно недоступны'});
    });
    app.get('/api/chart',async (request,reply) => {
      const q=z.object({instrumentId:instrumentSchema,
        before:z.coerce.number().int().positive().optional(),limit:z.coerce.number().int().min(1).max(1500).optional(),
        archive:z.literal('1').optional(),frame:z.enum(chartFrames).default('3m'),
        days:z.coerce.number().int().min(1).max(501).optional(),
        at:z.coerce.number().int().positive().max(8_640_000_000_000_000).optional(),panels:z.enum(['0','1']).default('1')}).safeParse(request.query);
      if(!q.success) return reply.code(400).send({error:'Некорректные параметры графика'});
      const {instrumentId,before,limit,archive,frame,at,panels,days}=q.data;
      if(archive==='1'&&data.chartArchive) {
        const controller=new AbortController();
        const close=()=>{if(!reply.raw.writableFinished)controller.abort();};
        reply.raw.once('close',close);
        try {return await data.chartArchive(instrumentId,before,limit,{frame,at,panels:panels==='1',...(days===undefined?{}:{days}),signal:controller.signal});}
        finally {reply.raw.removeListener('close',close);}
      }
      if(frame!=='3m'||at!==undefined||days!==undefined||(limit??0)>500) return reply.code(400).send({error:'Выбери архивный режим для этого запроса'});
      return data.chart(instrumentId,before,limit);
    });
  }
  app.server.on('upgrade',(req,socket,head) => {
    socket.on('error',()=>socket.destroy());
    const reject=(code:string) => socket.end('HTTP/1.1 '+code+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    if (req.url!=='/ws') return reject('404 Not Found');
    if (req.headers.origin!==options.origin) return reject('403 Forbidden');
    const token=(req.headers.cookie??'').split(';').map(x=>x.trim()).find(x=>x.startsWith(sessionKey+'='))?.slice(sessionKey.length+1);
    if(!token||!/^[0-9a-f]{64}$/.test(token))return reject('401 Unauthorized');
    const pending=upgrades.get(token)??new Set<import('node:stream').Duplex>();
    upgrades.set(token,pending);pending.add(socket);
    const cleanup=()=>{pending.delete(socket);if(!pending.size&&upgrades.get(token)===pending)upgrades.delete(token);};
    socket.once('close',cleanup);
    void getSession(token).then(session => {
      cleanup();socket.off('close',cleanup);
      if(socket.destroyed)return;
      if (!session || !token) return reject('401 Unauthorized');
      if (peers.size>=16) return reject('503 Service Unavailable');
      wss.handleUpgrade(req,socket,head,ws => {
        const peer:Peer={token,expiresAt:session.expiresAt,subscribed:false,catchingUp:false,early:[],seq:0,charts:new Set(),generation:-1,
          alive:true, rate:{at:0,count:0},timer:setTimeout(()=>ws.close(1008,'Session expired'),session.expiresAt-Date.now())};
        peers.set(ws,peer);
        ws.on('error',()=>ws.terminate());
        ws.on('pong',()=>{peer.alive=true;});
        ws.on('close',()=>{ clearTimeout(peer.timer); peers.delete(ws); });
        ws.on('message',raw => {
          const now=Date.now();
          if(now-peer.rate.at>=1000) peer.rate={at:now,count:0};
          if(++peer.rate.count>12) return ws.close(1008,'Rate limit');
          void (async () => {
            let payload:unknown;
            try { payload=JSON.parse(raw.toString()); } catch {return ws.close(1007,'Invalid JSON');}
            const message=clientMessage.safeParse(payload);
            if(!message.success || !options.data) return ws.close(1008,'Invalid subscription');
            const m=message.data;
            if(m.type==='feed.subscribe') {
              if(peer.subscribed) return ws.close(1008,'Feed already subscribed');
              peer.subscribed=true;
              peer.catchingUp=true;
              peer.seq=m.afterSeq;
              const current=await options.data.feedCursor?.();
              if(current!==undefined&&m.afterSeq>current) {
                send(ws,{type:'resync.required'});
                return ws.close(1013,'Resync required');
              }
              const backlog=await options.data.feed(m.afterSeq,1001);
              if(backlog.length>1000 || peer.early.length>1000) {
                send(ws,{type:'resync.required'});
                return ws.close(1013,'Resync required');
              }
              for(const signal of backlog) sendSignal(ws,peer,signal);
              for(const signal of peer.early) sendSignal(ws,peer,signal);
              peer.early=[];
              peer.catchingUp=false;
              send(ws,{type:'feed.ready',cursor:peer.seq});
            } else if (m.generation>peer.generation) {
              peer.generation=m.generation;
              peer.charts=new Set(m.ids);
              await Promise.all(m.ids.map(async id => {
                const chart=await options.data!.chart(id);
                if (m.generation===peer.generation) send(ws,{type:'chart.snapshot',chart,generation:m.generation});
              }));
            }
          })().catch(()=>ws.close(1011,'Subscription unavailable'));
        });
      });
    }).catch(()=>{cleanup();if(!socket.destroyed)reject('503 Service Unavailable');});
  });
  const heartbeat=setInterval(()=>{
    for(const [ws,peer] of peers) {
      if(!peer.alive) {ws.terminate(); continue;}
      peer.alive=false;
      ws.ping();
    }
  },30_000).unref();
  app.addHook('preClose',async () => {
    clearInterval(heartbeat);
    for(const pending of upgrades.values())for(const socket of pending)socket.destroy();
    for(const ws of peers.keys()) ws.terminate();
    wss.close();
  });

  return Object.assign(app,{
    publishPriceAlert(event:PriceAlertEvent) {
      for(const [ws,peer] of peers) if(peer.subscribed) send(ws,{type:'price-alert.created',event});
    },
    publishPriceAlertChange(alertId?:string) {
      for(const [ws,peer] of peers) if(peer.subscribed) send(ws,{type:'price-alert.changed',...(alertId?{alertId}:{})});
    },
    publishSignal(signal:Signal) {
      for(const [ws,peer] of peers) {
        if(peer.catchingUp) {
          if(peer.early.length<=1000) peer.early.push(signal);
        } else if(peer.subscribed) sendSignal(ws,peer,signal);
      }
    },
    publishBar(instrumentId:string,bar:Bar) {
      for(const [ws,peer] of peers) if(peer.charts.has(instrumentId)) send(ws,{type:'chart.patch',instrumentId,bar,generation:peer.generation});
    },
    invalidateChart(instrumentId:string) {
      for(const [ws,peer] of peers) if(peer.charts.has(instrumentId)) send(ws,{type:'chart.invalidate',instrumentId,generation:peer.generation});
    },
    publishPanels(instrumentId:string,points:{oi?:OiPoint;liq?:LiqPoint}) {
      for(const [ws,peer] of peers) if(peer.charts.has(instrumentId)) send(ws,{type:'chart.panels',instrumentId,...points,generation:peer.generation});
    },
    publishPump(id:string) {
      for(const [ws,peer] of peers) if(peer.subscribed) send(ws,{type:'pump.updated',id});
    },
    publishStatus(exchange:Exchange,status:SourceState) {
      for(const ws of peers.keys()) send(ws,{type:'source.status',exchange,status});
    },
  });
}

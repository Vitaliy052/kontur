import Fastify,{LogController} from 'fastify';
import cookie from '@fastify/cookie';
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {isIP} from 'node:net';
import {WebSocketServer,WebSocket} from 'ws';
import {whileConnected} from './client-signal.ts';
import {z} from 'zod';
import {clientMessage} from '../../../../packages/contracts/src/wire.ts';
import {chartFrames,frameMs} from '../../../../packages/contracts/src/time.ts';
import type {ChartLayers,ChartMode} from '../../../../packages/contracts/src/wire.ts';
import {instrumentSchema} from '../../../../packages/contracts/src/market.ts';
import type {ChartFrame} from '../../../../packages/contracts/src/time.ts';
import type {Bar,Exchange,SourceState} from '../../../../packages/contracts/src/market.ts';
import type {Bootstrap,Chart,LiqPoint,OiPoint,ServerMessage,Signal} from '../../../../packages/contracts/src/wire.ts';
import {hashFormat} from '../auth/hash.ts';
import {LoginLimit} from '../auth/login-limit.ts';

import type {PriceAlertEvent} from '../../../../packages/contracts/src/price-alerts.ts';

export type Session = {expiresAt:number; csrf:string};
export type SessionStore = {
  saveSession(hash:string, session:Session):Promise<void>;
  getSession(hash:string):Promise<Session|null>;
  deleteSession(hash:string):Promise<void>;
  deleteAllSessions?():Promise<number>;
};
export type AppData = {
  bootstrap():Promise<Bootstrap>;
  chart(id:string,before?:number,limit?:number):Promise<Chart>;
  chartArchive?(id:string,before:number|undefined,limit:number|undefined,view:{frame:ChartFrame;at?:number;panels:boolean;days?:number;signal?:AbortSignal;mode?:ChartMode}):Promise<Chart>;
  chartLayers?(id:string,frame:ChartFrame,from:number,before:number,panels:boolean):Promise<ChartLayers>;
  chartCurrent?(id:string,frame:ChartFrame,signal:AbortSignal):Promise<{bars:Bar[];asOf:number}|null>;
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
export function createApp(options:{origin:string;ownerHash:string;secureCookie:boolean;sessions?:SessionStore;data?:AppData;ready?:()=>Promise<void>;
  trustedProxyIp?:string;logStream?:{write(line:string):void}}) {
  if (!hashFormat.test(options.ownerHash)) throw Error('Некорректный OWNER_PASSWORD_HASH');
  if(options.trustedProxyIp && !isIP(options.trustedProxyIp)) throw Error('Нужен один IP-адрес TRUSTED_PROXY_IP');
  const app=Fastify({
    bodyLimit:128*1024,trustProxy:options.trustedProxyIp||false,
    logController:new LogController({disableRequestLogging:true}),
    logger:{
      level:process.env.LOG_LEVEL||'warn',stream:options.logStream,
      serializers:{
        req:req=>({method:req.method,url:req.routeOptions?.url}),
        // Messages, SQL details and nested causes can contain credentials.
        err:err=>({
          type:err?.name??'Error',message:'Ошибка сервера',code:err?.code,
          stack:err?.stack?.split('\n').filter(line=>line.startsWith('    at ')).join('\n')??'',
        }),
      },
    },
  });
  app.setErrorHandler<Error & {statusCode?:number;code?:string}>((error,request,reply)=>{
    if(reply.raw.destroyed&&error.name==='AbortError')return;
    if(error.code==='FST_STATIC_FORBIDDEN_PATH') return reply.callNotFound();
    const status=error?.statusCode;
    if(status && Number.isInteger(status) && status>=400 && status<500) {
      return reply.code(status).send(error);
    }
    request.log.error({err:error,method:request.method,route:request.routeOptions.url,status:500},'Ошибка обработки запроса');
    return reply.code(500).send({error:'Внутренняя ошибка сервера'});
  });
  app.addHook('onResponse',async(request,reply)=>{
    if(request.routeOptions.url==='/api/login' && reply.statusCode>=400) {
      request.log.warn({ip:request.ip,status:reply.statusCode},'Неудачный вход');
    }
  });
  const wss=new WebSocketServer({noServer:true,maxPayload:8192});
  const peers=new Map<WebSocket,Peer>();
  const upgrades=new Map<string,Set<import('node:stream').Duplex>>();
  const loginLimit=new LoginLimit();
  const cache=new Map<string,{until:number;session:Session}>();
  const pendingReads=new Set<{hash:string}>();
  void app.register(cookie);
  const getSession = async (token:string|undefined,fresh=false) => {
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    const hash=cookieDigest(token),hit=cache.get(hash),now=Date.now();
    if(!fresh && hit && hit.until>now) return hit.session;
    const read={hash};
    pendingReads.add(read);
    try {
      const session=await options.sessions?.getSession(hash);
      // A lookup started before logout must not restore a revoked session.
      if(!pendingReads.has(read)) return null;
      if(!session || !(session.expiresAt>Date.now())) {
        cache.delete(hash);
        return null;
      }
      if(cache.size>=512) cache.delete(cache.keys().next().value!);
      cache.set(hash,{until:Math.min(session.expiresAt,now+2000),session});
      return session;
    } finally {pendingReads.delete(read);}
  };
  function revokeSessions(token?:string) {
    const hash=token && cookieDigest(token);
    for(const read of pendingReads) if(!hash || read.hash===hash) pendingReads.delete(read);
    if(hash) cache.delete(hash);
    else cache.clear();
    for(const [key,sockets] of upgrades) if(!token || key===token) {
      for(const socket of sockets) socket.destroy();
    }
    for(const [ws,peer] of peers) if(!token || peer.token===token) ws.close(1008,'Session revoked');
  }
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
    const route=request.routeOptions.url;
    // @fastify/static registers GET and HEAD on /*.
    if ((request.method==='GET' || request.method==='HEAD') && (route==='/health' || route==='/*')) return;
    reply.header('Cache-Control','no-store');
    if (request.method==='POST' && route==='/api/login') return;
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
    const valid=await loginLimit.verify(request.ip,body.data.password,options.ownerHash);
    if(typeof valid==='object') {
      return reply.code(429).header('Retry-After',valid.retryAfter).send({error:'Повтори вход через '+valid.retryAfter+' с'});
    }
    if (!valid) return reply.code(401).send({error:'Неверный пароль'});
    if (!options.sessions) return reply.code(503).send({error:'Хранилище недоступно'});
    const token=randomBytes(32).toString('hex');
    const session={expiresAt:Date.now()+sessionDuration,csrf:randomBytes(32).toString('hex')};
    await options.sessions.saveSession(cookieDigest(token),session);
    return reply.setCookie(sessionKey,token,{path:'/',httpOnly:true,secure:options.secureCookie,sameSite:'strict',maxAge:sessionDuration/1000}).send({csrf:session.csrf});
  });
  app.get('/api/session',async request => ({csrf:(await getSession(request.cookies[sessionKey]))?.csrf}));
  app.post('/api/logout',async (request,reply) => {
    const token=request.cookies[sessionKey]!;
    await options.sessions?.deleteSession(cookieDigest(token));
    revokeSessions(token);
    return reply.clearCookie(sessionKey,{path:'/'}).send({ok:true});
  });
  app.post('/api/logout-all',async (_request,reply)=>{
    if(!options.sessions?.deleteAllSessions) return reply.code(503).send({error:'Хранилище недоступно'});
    await options.sessions.deleteAllSessions();
    revokeSessions();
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
        const current=data.chartCurrent&&await whileConnected(reply,signal=>data.chartCurrent!(instrumentId,frame,signal));
        if(current?.bars.length) return current;
      } catch{/* The bounded exchange request is retried by the visible chart. */}
      return reply.code(503).send({error:'Свежие свечи временно недоступны'});
    });
    if(data.chartLayers)app.get('/api/chart-layers',async(request,reply)=>{
      const q=z.object({instrumentId:instrumentSchema,frame:z.enum(chartFrames),
        from:z.coerce.number().int().nonnegative(),before:z.coerce.number().int().positive(),
        panels:z.enum(['0','1']).default('1')}).strict().safeParse(request.query);
      if(!q.success)return reply.code(400).send({error:'Некорректные параметры слоёв'});
      const {instrumentId,frame,from,before,panels}=q.data;
      if(before<=from||before>Date.now()+frameMs(frame)||before-from>Math.min(501*86400000,1500*frameMs(frame)))
        return reply.code(400).send({error:'Некорректный диапазон слоёв'});
      return data.chartLayers!(instrumentId,frame,from,before,panels==='1');
    });
    app.get('/api/chart',async (request,reply) => {
      const q=z.object({instrumentId:instrumentSchema,
        before:z.coerce.number().int().positive().optional(),limit:z.coerce.number().int().min(1).max(1500).optional(),
        archive:z.literal('1').optional(),frame:z.enum(chartFrames).default('3m'),
        mode:z.enum(['local','sync','mini']).optional(),
        days:z.coerce.number().int().min(1).max(501).optional(),
        at:z.coerce.number().int().positive().max(8_640_000_000_000_000).optional(),panels:z.enum(['0','1']).default('1')}).safeParse(request.query);
      if(!q.success) return reply.code(400).send({error:'Некорректные параметры графика'});
      const {instrumentId,before,limit,archive,frame,at,panels,days,mode}=q.data;
      if(mode&&(archive!=='1'||!data.chartArchive||mode==='mini'&&(frame!=='5m'||!limit||limit>68||before||at)))
        return reply.code(400).send({error:'Некорректный режим загрузки'});
      if(archive==='1'&&data.chartArchive) {
        // Browsers can hold the second identical GET until the first is cancelled.
        // Give that reader time to join the same historical exchange request.
        return whileConnected(reply,signal=>data.chartArchive!(instrumentId,before,limit,{frame,at,panels:panels==='1',
          ...(mode?{mode}:{}),...(days===undefined?{}:{days}),signal}),before===undefined?0:200);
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
    void getSession(token,true).then(session => {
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
        const chartRetries=new Set<NodeJS.Timeout>();
        function cancelChartRetries(){
          for(const timer of chartRetries)clearTimeout(timer);
          chartRetries.clear();
        }
        ws.on('close',()=>{cancelChartRetries();clearTimeout(peer.timer);peers.delete(ws);});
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
              cancelChartRetries();
              const generation=m.generation;
              const current=()=>ws.readyState===WebSocket.OPEN&&peer.generation===generation;
              async function snapshot(id:string,wait=1000):Promise<void>{
                try{
                  const chart=await options.data!.chart(id);
                  if(current())send(ws,{type:'chart.snapshot',chart,generation});
                }catch(error){
                  if(!current())return;
                  if(wait===1000)app.log.warn({err:error,instrumentId:id},'Повтор загрузки графика');
                  const retry=setTimeout(()=>{
                    chartRetries.delete(retry);
                    if(current())void snapshot(id,Math.min(30000,wait*2));
                  },wait);
                  chartRetries.add(retry);
                }
              }
              for(const id of m.ids)void snapshot(id);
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
    revokeAllSessions:()=>revokeSessions(),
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

import WebSocket from 'ws';
import type {RawData} from 'ws';
import type {Stream} from './adapter.ts';
import type {Socket} from 'node:net';
import type {Exchange} from '../../../../packages/contracts/src/market.ts';
import type {StreamKind,StreamTraffic} from './stream-traffic.ts';

type Subscription = {
  url:string; commands:object[]; heartbeat?:object; freshMs:number; rotationMs:number;
  exchange:Exchange;traffic?:StreamTraffic;
  tradeFreshMs?:number;
  process(raw:string,at:number,classify:(kind:StreamKind)=>void):'ack'|'error'|'market'|{tradeAt:number}|'other'|'invalid';
  onBadFrame?:()=>void;
};
export function openSocket(options:Subscription, signal:AbortSignal):Stream {
  let start!:()=>void;
  let reject!: (error:Error)=>void;
  let end!:(reason:string)=>void;
  const ready=new Promise<void>((resolve,fail)=>{start=resolve;reject=fail;});
  void ready.catch(()=>{});
  const done=new Promise<string>(resolve=>{end=resolve;});
  const socket=new WebSocket(options.url,{handshakeTimeout:12_000,maxPayload:2*1024*1024});
  const metrics=options.traffic?.[options.exchange];
  let transport:Socket|undefined,opened=false;
  let kind:StreamKind='other';
  const classify=(value:StreamKind)=>{kind=value;};
  // Count WS frames before permessage-deflate decoding, after the HTTP upgrade.
  const receive=(chunk:Buffer)=>options.traffic?.receive(options.exchange,chunk.byteLength);
  if(metrics)socket.once('upgrade',response=>{transport=response.socket;});
  let stopped=false;
  let subscribed=false;
  let healthAt=Date.now();
  let tradeAt=healthAt;
  const anomalies:number[]=[];
  function invalid(at:number) {
    options.onBadFrame?.();
    while(anomalies.length && at-anomalies[0]>=60_000) anomalies.shift();
    anomalies.push(at);
    if(anomalies.length>=5) finish('Серия некорректных ответов биржи');
  }
  let acks=0;
  let commands:NodeJS.Timeout|undefined;
  let index=0;
  function finish(reason:string) {
    if(stopped) return;
    stopped=true;
    if(opened&&metrics)metrics.active--;
    transport?.off('data',receive);
    clearTimeout(deadline);
    clearTimeout(rotation);
    clearInterval(liveness);
    clearInterval(ping);
    clearTimeout(commands);
    signal.removeEventListener('abort',abort);
    reject(Error(reason));
    end(reason);
    socket.terminate();
  }
  const abort=()=>finish('Остановка потока');
  let deadline=setTimeout(()=>finish('Таймаут открытия WebSocket'),18_000);
  const rotation=setTimeout(()=>finish('Плановое переподключение'),options.rotationMs);
  const liveness=setInterval(()=>{
    const now=Date.now();
    if(now-healthAt>options.freshMs) finish('Поток не присылает рыночные сообщения');
    else if(subscribed&&options.tradeFreshMs&&now-tradeAt>=options.tradeFreshMs){
      finish(healthAt>tradeAt?'Нет свежих сделок при активном потоке':'Нет сделок и других рыночных сообщений');
    }
  },5000);
  const ping=options.heartbeat?setInterval(()=>{
    if(socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify(options.heartbeat));
  },20_000):undefined;
  socket.on('open',()=>{
    if(stopped)return;
    opened=true;
    tradeAt=healthAt=Date.now();
    if(metrics){metrics.connections++;metrics.active++;transport?.on('data',receive);}
    clearTimeout(deadline);
    function sendNext() {
      if(stopped) return;
      socket.send(JSON.stringify(options.commands[index++]));
      if(index<options.commands.length) commands=setTimeout(sendNext,300);
    }
    if(options.commands.length) {
      deadline=setTimeout(()=>finish('Таймаут подтверждения подписки'),18_000);
      sendNext();
    }
    else {
      subscribed=true;
      clearTimeout(deadline);
      start();
    }
  });
  socket.on('message',(raw:RawData)=>{
    if(stopped) return;
    kind='other';
    const at=Date.now();
    let result:ReturnType<Subscription['process']>;
    try {
      result=options.process(raw.toString(),at,classify);
    } catch {return invalid(at);}
    finally{
      if(metrics){
        const bytes=Array.isArray(raw)?raw.reduce((n,b)=>n+b.byteLength,0):raw.byteLength;
        metrics.messages++;
        metrics.bytes+=bytes;
        metrics[kind]+=bytes;
      }
    }
    if(result==='invalid') return invalid(at);
    if(result==='error') return finish('Биржа отклонила подписку');
    if(typeof result==='object'){
      tradeAt=Math.max(tradeAt,Math.min(at,result.tradeAt));
      healthAt=at;
    }else if(result==='market')healthAt=at;
    if(!subscribed&&result==='ack'&&++acks===options.commands.length) {
      subscribed=true;
      clearTimeout(deadline);
      start();
    }
  });
  socket.on('error',err=>finish('Ошибка WS: '+err.message));
  socket.on('close',code=>finish('Разрыв WS '+code));
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted) abort();
  return {ready,done,close:abort,setPaused(paused){
    if(stopped||socket.readyState!==WebSocket.OPEN)return;
    if(paused)socket.pause();else socket.resume();
  }};
}
export function batches<T>(items:T[],size:number) {
  const result:T[][]=[];
  for(let i=0;i<items.length;i+=size) result.push(items.slice(i,i+size));
  return result;
}

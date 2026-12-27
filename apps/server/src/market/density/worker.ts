import {parentPort,workerData} from 'node:worker_threads';
import {setDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';
import WebSocket from 'ws';
import {MirrorCache,OrderBook,resetMirror,type Command,type Diff,type Report,type Target} from './book.ts';
import type {DensityConfig,DepthHealth} from '../../../../../packages/contracts/src/density.ts';
import type {Observation} from './observations.ts';

setDefaultAutoSelectFamilyAttemptTimeout(1000);
type Entry={memory:Map<number,number>;target:Target;book?:OrderBook;buffer:Diff[];token?:number;retry:number;last:number;lateSince?:number;received?:number};
const health:DepthHealth={open:0,groups:0,reconnects:0,gaps:0,messages:0,bytes:0,threadCpuUs:0,booksWithRange:0};
let config:DensityConfig,serial=0;
const send=(event:Report)=>parentPort!.postMessage(event);
function issue(reason:string){
  health.lastIssue=reason;health.lastIssueAt=Date.now();
}
function reset(e:Entry,wait=0){
  if(e.token)send({kind:'cancel',symbol:e.target.symbol,token:e.token});
  e.book=undefined;e.token=undefined;e.buffer=[];e.retry=Date.now()+wait;e.lateSince=undefined;e.received=undefined;
}
function request(e:Entry){
  if(e.target.paused||e.book||e.token||!e.buffer.length||Date.now()<e.retry)return;
  e.token=++serial;
  send({kind:'read',symbol:e.target.symbol,token:e.token});
}
function gap(e:Entry){
  health.gaps++;issue('Разрыв стакана '+e.target.symbol);reset(e,2000);
}

// A channel owns its sequence state. Reconnecting one never invalidates another.
class Channel{
  entries=new Map<string,Entry>();
  subscribed=new Set<string>();
  ws?:WebSocket;
  reconnect=0;
  delay=1000;
  close(reason?:string){
    const socket=this.ws;
    this.ws=undefined;socket?.terminate();
    this.subscribed.clear();
    for(const entry of this.entries.values())reset(entry);
    if(reason){
      health.reconnects++;issue(reason);
      this.reconnect=Date.now()+this.delay+Math.random()*800;
      this.delay=Math.min(30000,this.delay*2);
      report();
    }
  }
  connect(){
    const socket=this.ws=new WebSocket(workerData.url,{handshakeTimeout:15000,maxPayload:2097152});
    socket.on('error',()=>socket.terminate());
    socket.on('close',code=>{if(this.ws===socket)this.close('WebSocket '+code);});
    socket.on('open',()=>{if(this.ws===socket)this.sync();});
    socket.on('message',raw=>{
      if(this.ws!==socket)return;
      const frame=raw.toString();
      health.messages++;health.bytes+=Buffer.byteLength(frame);
      try{
        const message=JSON.parse(frame);
        if(message.code!=null){this.close('Binance '+Number(message.code));return;}
        const d:Diff=message.data;
        if(!d)return;
        const entry=this.entries.get(d.s);
        if(!entry||!this.subscribed.has(d.s))return;
        const now=Date.now();
        if(!Number.isFinite(d.E)||d.E>now+5000){gap(entry);return;}
        entry.received=now;
        if(now-d.E>5000)entry.lateSince??=now;
        else entry.lateSince=undefined;
        this.delay=1000;entry.last=Math.min(now,d.E);
        if(!entry.book){
          entry.buffer.push(d);
          if(entry.buffer.length>100)entry.buffer.shift();
          request(entry);
        }else{
          try{entry.book.push(d,now);}catch{gap(entry);}
        }
      }catch{this.close('Ошибка сообщения стакана');}
    });
  }
  sync(){
    if(!this.entries.size){if(this.ws)this.close();return;}
    const now=Date.now();
    if(!this.ws){if(now>=this.reconnect)this.connect();return;}
    if(this.ws.readyState!==WebSocket.OPEN)return;
    if(this.subscribed.size&&[...this.subscribed].every(s=>{
      const e=this.entries.get(s);
      return e&&now-(e.received??e.last)>30000;
    })){this.close('Нет обновлений 30 с');return;}
    const remove=[...this.subscribed].filter(s=>!this.entries.has(s));
    for(const [s,e] of this.entries){
      if(!this.subscribed.has(s))continue;
      if(now-(e.received??e.last)<=30000&&(!e.lateSince||now-e.lateSince<=3000))continue;
      issue((e.lateSince?'Задержка стакана ':'Нет обновлений 30 с · ')+s);
      health.resubscriptions=(health.resubscriptions??0)+1;
      reset(e);remove.push(s);
    }
    // Stage subscriptions while the shared REST budget serves snapshot requests.
    const pending=[...this.entries].filter(([s,e])=>!e.target.paused&&this.subscribed.has(s)&&!e.book&&now-e.last<12000).length;
    const add=[...this.entries.keys()].filter(s=>!this.entries.get(s)!.target.paused&&!this.subscribed.has(s)).slice(0,Math.max(0,3-pending));
    for(const [method,symbols] of [['UNSUBSCRIBE',remove],['SUBSCRIBE',add]] as const){
      if(symbols.length)this.ws.send(JSON.stringify({method,params:symbols.map(s=>s.toLowerCase()+'@depth'),id:++serial}));
    }
    for(const s of remove)this.subscribed.delete(s);
    for(const s of add){this.subscribed.add(s);this.entries.get(s)!.last=now;}
  }
}

const mirrors=new MirrorCache();
const owners=new Map<string,Channel>();
const channels=new Set<Channel>();
const capacity=25;
function report(){
  const asOf=Date.now(),ready:string[]=[],shallow:string[]=[],levels=[],hidden=[];
  const withoutMaker:string[]|undefined=asOf<workerData.sampleUntil?[]:undefined;
  const observations:Observation[]|undefined=withoutMaker?[]:undefined;
  health.groups=channels.size;
  health.open=[...channels].filter(c=>c.ws?.readyState===WebSocket.OPEN).length;
  health.booksWithRange=0;
  for(const [symbol,channel] of owners){
    const e=channel.entries.get(symbol)!;
    // Hide a silent book. The next update must still join the exact previous sequence.
    if(e.target.paused||!e.book?.synced||asOf-e.last>5000)continue;
    ready.push(symbol);
    if(e.target.reach?.natr5m!=null)health.booksWithRange++;
    if(e.book.shallow)shallow.push(symbol);
    const ranked=e.book.ranked(asOf,withoutMaker,observations);
    levels.push(...ranked.levels);hidden.push(...ranked.hidden);
  }
  const cpu=process.threadCpuUsage();
  health.threadCpuUs=cpu.user+cpu.system;
  send({kind:'report',data:{asOf,ready,shallow,levels,hidden,health,withoutMaker,observations}});
}
parentPort!.on('message',(cmd:Command)=>{
  const now=Date.now();
  if(cmd.kind==='targets'){
    if(config&&resetMirror(config,cmd.config)){
      mirrors.clear();
      for(const c of channels)for(const entry of c.entries.values())entry.memory.clear();
    }
    config=cmd.config;
    const desired=new Set(cmd.targets.map(t=>t.symbol));
    for(const [symbol,channel] of owners)if(!desired.has(symbol)){
      const entry=channel.entries.get(symbol)!;
      mirrors.release(symbol,entry.memory);
      reset(entry);channel.entries.delete(symbol);owners.delete(symbol);
    }
    mirrors.expire(now,config.mirrorMemorySec);
    // Spread the busiest contracts across channels at startup. Stagger handshakes.
    let delay=0;
    while(channels.size*capacity<desired.size){
      const channel=new Channel();
      channel.reconnect=now+delay;
      channels.add(channel);delay+=600;
    }
    for(const target of cmd.targets){
      const e=owners.get(target.symbol)?.entries.get(target.symbol);
      if(e){e.target=target;e.book?.update(target,config,now);continue;}
      // Fill existing slots without moving surviving books during rotation.
      const channel=[...channels].reduce((a,b)=>a.entries.size<=b.entries.size?a:b);
      channel.entries.set(target.symbol,{target,memory:mirrors.take(target.symbol),buffer:[],last:now,retry:0});
      owners.set(target.symbol,channel);
    }
    for(const c of channels){c.sync();if(!c.entries.size)channels.delete(c);}
    return;
  }
  const e=owners.get(cmd.symbol)?.entries.get(cmd.symbol);
  if(cmd.kind==='fills'){e?.book?.executions(cmd.fills,now);return;}
  if(!e||cmd.token!==e.token)return;
  e.token=undefined;
  if(!cmd.data){issue('Нет снимка '+cmd.symbol);reset(e,10000);return;}
  try{
    const book=new OrderBook(cmd.data,e.target,config,e.memory);
    for(const diff of e.buffer)book.push(diff,now);
    e.book=book;e.buffer=[];
  }catch{gap(e);}
});
setInterval(()=>{
  for(const c of channels){
    c.sync();
    for(const e of c.entries.values())request(e);
  }
  report();
},1000);

import type {Bar} from '../../../../packages/contracts/src/market.ts';
import {preferChartBar} from '../../../../packages/contracts/src/chart-bars.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../../../packages/contracts/src/time.ts';
import type {NativeChartSource} from './chart-history.ts';
import {TemporaryRestError} from '../exchanges/rest.ts';
import {setTimeout as sleep} from 'node:timers/promises';
import {missingRanges} from './chart-ranges.ts';

type Slot={bar?:Bar;received:number;checked:number;bucket:number;bytes:number;unknown?:boolean;used:number};
type Flight={from:number;to:number;work:Promise<void>;controller:AbortController;readers:number;promote?:()=>void};
type Series={id:string;slots:Map<number,Slot>;flights:Set<Flight>;valid:boolean;used:number};
type Lane={active:number;background:number;pending:number;queueWaitMs:number;maxQueueWaitMs:number;rejected:number;restQueueWaitMs:number;maxRestQueueWaitMs:number;waiting:{priority:number;run:()=>void}[]};
export class HistoryUnavailable extends Error {
  readonly bars:Bar[];
  constructor(bars:Bar[],cause:unknown) {super('History temporarily unavailable',{cause});this.bars=bars;}
}
// Only trade-price USDT perpetual bars enter this cache. User/session data never does.
export class SharedChartHistory {
  private series=new Map<string,Series>();
  private lanes=new Map<string,Lane>();
  private sourceMetrics=new Map<string,{loads:number;bars:number;bytes:number;weight:number;errors:number;retries:number}>();
  private now:()=>number;
  private maxBytes:number;
  private maxSeries:number;
  private maxPending:number;
  private bytes=0;
  private counters={hits:0,joins:0,loads:0,retries:0,barsReceived:0,sourceBytes:0,weight:0,errors:0,rejected:0,evictions:0,queueWaitMs:0,maxQueueWaitMs:0,restQueueWaitMs:0,maxRestQueueWaitMs:0};
  private load:NativeChartSource;
  private network?:{signal:AbortSignal};
  constructor(load:NativeChartSource,options:{now?:()=>number;maxBytes?:number;maxSeries?:number;maxPending?:number;network?:{signal:AbortSignal}}={}) {
    this.load=load;
    this.network=options.network;
    this.now=options.now??(()=>Date.now());this.maxBytes=options.maxBytes??32*1024*1024;
    this.maxSeries=options.maxSeries??512;this.maxPending=options.maxPending??32;
  }
  stats() {return {...this.counters,bytes:this.bytes,series:this.series.size,
    bars:[...this.series.values()].reduce((n,s)=>n+[...s.slots.values()].filter(v=>v.bar).length,0),
    pending:[...this.lanes.values()].reduce((n,l)=>n+l.pending,0),
    exchanges:Object.fromEntries([...this.lanes].map(([key,{waiting,...lane}])=>[key,{...lane,queued:waiting.length,...this.sourceMetrics.get(key)}]))};}
  invalidate(id:string,from=-Infinity,to=Infinity,frame?:ChartFrame) {
    for(const [key,s] of this.series)if(s.id===id&&(!frame||key.endsWith('|'+frame))) {
      // Generation replacement also fences results that started before the repair.
      s.valid=false;const slots=new Map([...s.slots].filter(([at])=>at<from||at>=to));
      for(const [at,v] of s.slots)if(at>=from&&at<to)this.bytes-=v.bytes;
      this.series.set(key,{...s,slots,flights:new Set(),valid:true});
    }
  }
  peek(id:string,before:number,limit:number,frame:ChartFrame){
    const s=this.series.get(id+'|trade|'+frame),bars:Bar[]=[];
    if(!s)return bars;
    const step=frameMs(frame),end=frameBucket(before,frame);
    for(let t=Math.max(0,end-limit*step);t<end;t+=step){
      const bar=s.slots.get(t)?.bar;
      if(bar)bars.push({...bar});
    }
    return bars;
  }
  asOf(id:string,before:number,limit:number,frame:ChartFrame) {
    const s=this.series.get(id+'|trade|'+frame),from=before-limit*frameMs(frame);
    const times=s?[...s.slots].filter(([at,v])=>at>=from&&at<before&&v.bar).map(([,v])=>v.received):[];
    return times.length?Math.min(...times):undefined;
  }
  async read(id:string,before:number,limit:number,frame:ChartFrame,signal?:AbortSignal,view?:{fixed?:boolean;background?:boolean}):Promise<Bar[]> {
    signal?.throwIfAborted();
    const step=frameMs(frame),to=frameBucket(before,frame),from=Math.max(0,to-limit*step),key=id+'|trade|'+frame;
    let s=this.series.get(key);
    if(!s){s={id,slots:new Map(),flights:new Set(),valid:true,used:this.now()};this.series.set(key,s);}
    s.used=this.now();
    const snapshot=()=>{
      const bars:Bar[]=[];
      for(let at=from;at<to;at+=step){const bar=s.slots.get(at)?.bar;if(bar)bars.push({...bar});}
      return bars;
    };
    const wait=async(flights:Flight[])=>{
      for(const flight of flights)flight.readers++;
      const cancelled=Promise.withResolvers<never>();
      const abort=()=>cancelled.reject(signal!.reason);
      signal?.addEventListener('abort',abort,{once:true});
      try{
        if(signal?.aborted)abort();
        await Promise.race([Promise.all(flights.map(f=>f.work)),cancelled.promise]);
      }finally{
        signal?.removeEventListener('abort',abort);
        for(const flight of flights)if(--flight.readers===0&&s.flights.delete(flight)){
          flight.controller.abort();
        }
      }
    };
    try {
      // A caller can wait on an intersecting flight without locking unrelated ranges.
      for(;;) {
        const overlap=[...s.flights].filter(f=>f.from<to&&f.to>from);
        if(!overlap.length)break;
        if(!view?.background)for(const flight of overlap)flight.promote?.();
        this.counters.joins++;await wait(overlap);
      }
      if(!s.valid)throw Error('History invalidated');
      const now=this.now(),current=frameBucket(now,frame);
      const missing:number[]=[];
      for(let at=from;at<to;at+=step) {
        const slot=s.slots.get(at),tail=!view?.fixed&&at>=current-2*step;
        if(slot)slot.used=now;
        const fresh=slot&&now-(slot.unknown?slot.checked:slot.received)<(slot.unknown?2000:slot.bar?(tail?2000:15*60_000):30_000)&&
          (!tail||slot.bucket===current)&&(!slot.bar||slot.bar.final||slot.bucket===current);
        if(!fresh)missing.push(at);
      }
      if(!missing.length)this.counters.hits++;
      else this.network?.signal.throwIfAborted();
      const tasks:Flight[]=[];
      const requested=new Set(missing);
      for(const {start,end} of missingRanges(missing,step)) {
        const count=(end-start)/step,series=s;
        const flight:Flight={from:start,to:end,work:Promise.resolve(),controller:new AbortController(),readers:0};
        const stop=this.network?AbortSignal.any([flight.controller.signal,this.network.signal]):flight.controller.signal;
        // Register synchronously before invoking the source (including queue admission).
        series.flights.add(flight);
        flight.work=this.schedule(id.split(':')[0],view?.background?2:end>=current?0:1,stop,flight,async (lane,background)=>{
          const exchange=id.split(':')[0];
          let metrics=this.sourceMetrics.get(exchange);
          if(!metrics){metrics={loads:0,bars:0,bytes:0,weight:0,errors:0,retries:0};this.sourceMetrics.set(exchange,metrics);}
          const onDispatch=(waitMs:number)=>{
            lane.restQueueWaitMs+=waitMs;this.counters.restQueueWaitMs+=waitMs;
            lane.maxRestQueueWaitMs=Math.max(lane.maxRestQueueWaitMs,waitMs);
            this.counters.maxRestQueueWaitMs=Math.max(this.counters.maxRestQueueWaitMs,waitMs);
          };
          const loadPage=async(until:number,amount:number)=>{
            // Bound stalled sources (including a prefix probe), excluding
            // RestClient pacing and shared host cooldown from the deadline.
            const controller=new AbortController();
            const deadline=Promise.withResolvers<never>();
            let timer:NodeJS.Timeout;
            const arm=()=>{timer=setTimeout(()=>{
              controller.abort();
              deadline.reject(Error('History timeout'));
            },13_000);};
            arm();
            try {
              stop.throwIfAborted();
              const page=this.load(id,until,amount,frame,AbortSignal.any([controller.signal,stop]),{
                background,onQueued:()=>clearTimeout(timer),
                onDispatch:ms=>{clearTimeout(timer);arm();onDispatch(ms);},
              });
              return await Promise.race([page,deadline.promise]);
            } finally {clearTimeout(timer!);}
          };
          const fetch=async(until:number,amount:number)=>{
            for(let attempt=0;;attempt++) {
              this.counters.loads++;
              const weight=id.startsWith('binance:')?(amount<100?1:amount<500?2:5):1;
              this.counters.weight+=weight;metrics.loads++;metrics.weight+=weight;
              try {return await loadPage(until,amount);}catch(error) {
                metrics.errors++;
                // Rate-limit cooldown remains owned by RestClient/Retry-After. A
                // short transient retry is shared by all consumers of this flight.
                if(attempt||stop.aborted||!(error instanceof TemporaryRestError||error instanceof TypeError)||/429|418|10006|403/.test(String(error)))throw error;
                this.counters.retries++;metrics.retries++;await sleep(150+Math.random()*150,undefined,{signal:stop});
              }
            }
          };
          const valid=(bar:Bar)=>bar.openAt>=start&&bar.openAt<end&&frameBucket(bar.openAt,frame)===bar.openAt;
          let primary:Bar[]|undefined,observedAt:number|undefined;
          const loadPages=async()=>{
            const batch=await fetch(end,count);
            primary=batch;observedAt=this.now();
            const first=Math.min(...batch.filter(valid).map(bar=>bar.openAt));
            let emptyPrefix=start;
            // A short page alone cannot establish a listing boundary. Confirm
            // its leading absence once, within this flight's queue slot.
            // Never reinterpret an omitted known candle as empty.
            if(first>start&&first<end) {
              let known=false;
              for(let at=start;at<first;at+=step)if(series.slots.get(at)?.bar){known=true;break;}
              if(!known) {
                const prefix=await fetch(first,(first-start)/step);
                if(!prefix.length)emptyPrefix=first;
                return {batch:[...batch,...prefix],emptyPrefix};
              }
            }
            return {batch,emptyPrefix};
          };
          const {batch,emptyPrefix}=await loadPages().catch(error=>{
            // Preserve the candles already received if only the bounded
            // prefix check failed. Their omissions remain unknown below.
            if(!primary?.length)throw error;
            return {batch:primary,emptyPrefix:start};
          });
          stop.throwIfAborted();
          if(!series.valid)throw Error('History invalidated');
          const received=observedAt??this.now(),bucket=frameBucket(received,frame),incoming=new Map<number,Bar>();
          for(const bar of batch)if(valid(bar))
            incoming.set(bar.openAt,preferChartBar(incoming.get(bar.openAt),bar));
          this.counters.barsReceived+=batch.length;
          const sourceBytes=Buffer.byteLength(JSON.stringify(batch));
          this.counters.sourceBytes+=sourceBytes;metrics.bars+=batch.length;metrics.bytes+=sourceBytes;
          for(let at=start;at<end;at+=step) {
            if(!requested.has(at))continue;
            const old=series.slots.get(at),bar=incoming.get(at);
            // Successful omissions have finite negative freshness, never permanent coverage.
            const preferred=bar?preferChartBar(old?.bar,bar):old?.bar;
            const value=preferred?{...preferred}:undefined;
            const bytes=value?Buffer.byteLength(JSON.stringify(value))*2+160:96;
            this.bytes+=bytes-(old?.bytes??0);
            series.slots.set(at,{bar:value,received:preferred&&preferred===old?.bar?old.received:received,checked:received,
              bucket:bar&&preferred&&preferred===old?.bar?old.bucket:bucket,bytes,
              unknown:!bar&&(!!old?.bar||incoming.size>0&&at>=emptyPrefix),used:received});
          }
        }).finally(()=>{series.flights.delete(flight);this.trim();});
        tasks.push(flight);
      }
      if(tasks.length)await wait(tasks);
      if(!s.valid)throw Error('History invalidated');
      if([...s.slots].some(([at,v])=>at>=from&&at<to&&v.unknown))throw Error('Incomplete history page');
      return snapshot();
    } catch(error) {
      if(signal?.aborted||!s.valid)throw error;
      this.counters.errors++;throw new HistoryUnavailable(snapshot(),error);
    } finally {this.trim();}
  }
  private trim() {
    // A long archive walk cannot evict an instrument's recently viewed window.
    const perSeries=Math.max(1024,Math.floor(this.maxBytes/4));
    if(this.bytes<=perSeries&&this.series.size<=this.maxSeries)return;
    for(const s of this.series.values())if(!s.flights.size) {
      let size=[...s.slots.values()].reduce((n,v)=>n+v.bytes,0);
      if(size<=perSeries)continue;
      for(const [at,v] of [...s.slots].sort(([,a],[,b])=>a.used-b.used)) {
        if(size<=perSeries)break;
        s.slots.delete(at);size-=v.bytes;this.bytes-=v.bytes;this.counters.evictions++;
      }
    }
    for(const [key,s] of [...this.series].sort(([,a],[,b])=>a.used-b.used)) {
      if(this.bytes<=this.maxBytes&&this.series.size<=this.maxSeries)break;
      if(s.flights.size)continue;
      for(const v of s.slots.values())this.bytes-=v.bytes;
      this.series.delete(key);this.counters.evictions++;
    }
  }
  private schedule(exchange:string,priority:number,signal:AbortSignal,flight:Flight,run:(lane:Lane,background:boolean)=>Promise<void>):Promise<void> {
    let lane=this.lanes.get(exchange);if(!lane){lane={active:0,background:0,pending:0,waiting:[],queueWaitMs:0,maxQueueWaitMs:0,rejected:0,restQueueWaitMs:0,maxRestQueueWaitMs:0};this.lanes.set(exchange,lane);}
    const l=lane;
    const limit=this.network&&priority===2?Math.max(1,this.maxPending-4):this.maxPending;
    if(l.pending>=limit){l.rejected++;this.counters.rejected++;return Promise.reject(Error('History queue full'));}
    l.pending++;const queued=performance.now();
    return new Promise<void>((resolve,reject)=>{
      const pump=()=>{
        l.waiting.sort((a,b)=>a.priority-b.priority);
        while(l.active<4&&l.waiting.length){
          if(this.network&&l.background&&l.waiting[0].priority===2)break;
          l.waiting.shift()!.run();
        }
      };
      const cancel=()=>{
        const index=l.waiting.findIndex(job=>job.run===start);
        if(index!==-1){l.waiting.splice(index,1);l.pending--;reject(signal.reason);}
      };
      const start=()=>{
        flight.promote=undefined;
        const background=job.priority===2;
        if(background)l.background++;
        signal.removeEventListener('abort',cancel);
        l.active++;
        const waitMs=performance.now()-queued;
        l.queueWaitMs+=waitMs;this.counters.queueWaitMs+=waitMs;
        l.maxQueueWaitMs=Math.max(l.maxQueueWaitMs,waitMs);
        this.counters.maxQueueWaitMs=Math.max(this.counters.maxQueueWaitMs,waitMs);
        void Promise.resolve().then(()=>run(l,background)).then(resolve,reject).finally(()=>{
          l.active--;l.pending--;
          if(background)l.background--;
          pump();
        });
      };
      const job={priority,run:start};
      flight.promote=()=>{job.priority=0;pump();};
      l.waiting.push(job);
      signal.addEventListener('abort',cancel,{once:true});
      pump();
    });
  }
}

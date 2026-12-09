import type {Bar} from '../../../../packages/contracts/src/market.ts';
import {preferChartBar} from '../../../../packages/contracts/src/chart-bars.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../../../packages/contracts/src/time.ts';
import type {NativeChartSource} from './chart-history.ts';
import {TemporaryRestError} from '../exchanges/rest.ts';
import {setTimeout as sleep} from 'node:timers/promises';

type Slot={bar?:Bar;received:number;checked:number;bucket:number;bytes:number;unknown?:boolean;used:number};
type Flight={from:number;to:number;work:Promise<void>};
type Series={id:string;slots:Map<number,Slot>;flights:Set<Flight>;valid:boolean;used:number};
type Lane={active:number;pending:number;waiting:{priority:number;run:()=>void}[]};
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
  private counters={hits:0,joins:0,loads:0,retries:0,barsReceived:0,sourceBytes:0,weight:0,errors:0,rejected:0,evictions:0,queueWaitMs:0};
  private load:NativeChartSource;
  constructor(load:NativeChartSource,options:{now?:()=>number;maxBytes?:number;maxSeries?:number;maxPending?:number}={}) {
    this.load=load;
    this.now=options.now??(()=>Date.now());this.maxBytes=options.maxBytes??32*1024*1024;
    this.maxSeries=options.maxSeries??512;this.maxPending=options.maxPending??32;
  }
  stats() {return {...this.counters,bytes:this.bytes,series:this.series.size,
    bars:[...this.series.values()].reduce((n,s)=>n+[...s.slots.values()].filter(v=>v.bar).length,0),
    pending:[...this.lanes.values()].reduce((n,l)=>n+l.pending,0),
    exchanges:Object.fromEntries([...this.lanes].map(([key,l])=>[key,{active:l.active,pending:l.pending,queued:l.waiting.length,...this.sourceMetrics.get(key)}]))};}
  invalidate(id:string,from=-Infinity,to=Infinity) {
    for(const [key,s] of this.series)if(s.id===id) {
      // Generation replacement also fences results that started before the repair.
      s.valid=false;const slots=new Map([...s.slots].filter(([at])=>at<from||at>=to));
      for(const [at,v] of s.slots)if(at>=from&&at<to)this.bytes-=v.bytes;
      this.series.set(key,{...s,slots,flights:new Set(),valid:true});
    }
  }
  asOf(id:string,before:number,limit:number,frame:ChartFrame) {
    const s=this.series.get(id+'|trade|'+frame),from=before-limit*frameMs(frame);
    const times=s?[...s.slots].filter(([at,v])=>at>=from&&at<before&&v.bar).map(([,v])=>v.received):[];
    return times.length?Math.min(...times):undefined;
  }
  async read(id:string,before:number,limit:number,frame:ChartFrame,signal?:AbortSignal,view?:{fixed?:boolean}):Promise<Bar[]> {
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
    const wait=(work:Promise<void>)=>{
      if(!signal)return work;
      return new Promise<void>((resolve,reject)=>{
        const abort=()=>{cleanup();reject(signal.reason);};
        const cleanup=()=>signal.removeEventListener('abort',abort);
        signal.addEventListener('abort',abort,{once:true});
        work.then(()=>{cleanup();resolve();},e=>{cleanup();reject(e);});
        if(signal.aborted)abort();
      });
    };
    try {
      // A caller can wait on an intersecting flight without locking unrelated ranges.
      for(;;) {
        const overlap=[...s.flights].filter(f=>f.from<to&&f.to>from);
        if(!overlap.length)break;
        this.counters.joins++;await wait(Promise.all(overlap.map(f=>f.work)).then(()=>{}));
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
      const tasks:Promise<void>[]=[];
      for(let i=0;i<missing.length;) {
        const start=missing[i];let end=start+step;i++;
        while(i<missing.length&&missing[i]===end&&(end-start)/step<500){end+=step;i++;}
        const count=(end-start)/step,series=s;
        const flight:Flight={from:start,to:end,work:Promise.resolve()};
        // Register synchronously before invoking the source (including queue admission).
        series.flights.add(flight);
        flight.work=this.schedule(id.split(':')[0],end>=current?0:1,async()=>{
          const exchange=id.split(':')[0];
          let metrics=this.sourceMetrics.get(exchange);
          if(!metrics){metrics={loads:0,bars:0,bytes:0,weight:0,errors:0,retries:0};this.sourceMetrics.set(exchange,metrics);}
          const controller=new AbortController();let timer:NodeJS.Timeout;
          const fetch=async()=>{
            for(let attempt=0;;attempt++) {
              this.counters.loads++;
              const weight=id.startsWith('binance:')?(count<100?1:count<500?2:5):1;
              this.counters.weight+=weight;metrics.loads++;metrics.weight+=weight;
              try {return await this.load(id,end,count,frame,controller.signal);}catch(error) {
                metrics.errors++;
                // Rate-limit cooldown remains owned by RestClient/Retry-After. A
                // short transient retry is shared by all consumers of this flight.
                if(attempt||controller.signal.aborted||!(error instanceof TemporaryRestError||error instanceof TypeError)||/429|418/.test(String(error)))throw error;
                this.counters.retries++;metrics.retries++;await sleep(150+Math.random()*150,undefined,{signal:controller.signal});
              }
            }
          };
          const batch=await Promise.race([fetch(),
            new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('History timeout'));},13000);})])
            .finally(()=>clearTimeout(timer));
          if(!series.valid)throw Error('History invalidated');
          const received=this.now(),bucket=frameBucket(received,frame),incoming=new Map<number,Bar>();
          for(const bar of batch)if(bar.openAt>=start&&bar.openAt<end&&frameBucket(bar.openAt,frame)===bar.openAt)
            incoming.set(bar.openAt,preferChartBar(incoming.get(bar.openAt),bar));
          this.counters.barsReceived+=batch.length;
          const sourceBytes=Buffer.byteLength(JSON.stringify(batch));
          this.counters.sourceBytes+=sourceBytes;metrics.bars+=batch.length;metrics.bytes+=sourceBytes;
          for(let at=start;at<end;at+=step) {
            const old=series.slots.get(at),bar=incoming.get(at);
            // Successful omissions have finite negative freshness, never permanent coverage.
            const preferred=bar?preferChartBar(old?.bar,bar):old?.bar;
            const value=preferred?{...preferred}:undefined;
            const bytes=value?Buffer.byteLength(JSON.stringify(value))*2+160:96;
            this.bytes+=bytes-(old?.bytes??0);
            series.slots.set(at,{bar:value,received:preferred&&preferred===old?.bar?old.received:received,checked:received,
              bucket:bar&&preferred&&preferred===old?.bar?old.bucket:bucket,bytes,unknown:!bar&&incoming.size>0,used:received});
          }
        }).finally(()=>{series.flights.delete(flight);this.trim();});
        tasks.push(flight.work);
      }
      await wait(Promise.all(tasks).then(()=>{}));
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
  private schedule(exchange:string,priority:number,run:()=>Promise<void>):Promise<void> {
    let lane=this.lanes.get(exchange);if(!lane){lane={active:0,pending:0,waiting:[]};this.lanes.set(exchange,lane);}
    const l=lane;
    if(l.pending>=this.maxPending){this.counters.rejected++;return Promise.reject(Error('History queue full'));}
    l.pending++;const queued=performance.now();
    return new Promise<void>((resolve,reject)=>{
      const start=()=>{
        l.active++;this.counters.queueWaitMs+=performance.now()-queued;
        void Promise.resolve().then(run).then(resolve,reject).finally(()=>{
          l.active--;l.pending--;
          l.waiting.sort((a,b)=>a.priority-b.priority);l.waiting.shift()?.run();
        });
      };
      if(l.active<4)start();else l.waiting.push({priority,run:start});
    });
  }
}

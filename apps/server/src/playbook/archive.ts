import {Worker} from 'node:worker_threads';
import type {Exchange} from '../../../../packages/contracts/src/market.ts';
import {SharedRead} from '../market/shared-read.ts';
import type {DayCache} from './day-cache.ts';

type Day=Float64Array&{aggregated?:boolean};
type Source=(exchange:Exchange,symbol:string,start:number,signal:AbortSignal)=>Promise<Day>;
export class ArchiveDenied extends Error{}
export class ArchiveMissing extends Error{}
export class NetworkDisabled extends Error{}
export const fetchDay:Source=(exchange,symbol,start,signal)=>new Promise((resolve,reject)=>{
  signal.throwIfAborted();
  const worker=new Worker(new URL('./worker.ts',import.meta.url),{workerData:{exchange,symbol,start},execArgv:[]});
  const stop=()=>{void worker.terminate();reject(signal.reason);};
  signal.addEventListener('abort',stop,{once:true});
  worker.once('message',({day,status,reason,aggregated})=>{
    if(day instanceof Float64Array)resolve(Object.assign(day,{aggregated}));
    else reject(status===404?new ArchiveMissing():status===403?new ArchiveDenied():Error(reason??'Archive HTTP '+status));
    void worker.terminate();
  });
  worker.once('error',reject);
  worker.once('exit',()=>{
    signal.removeEventListener('abort',stop);
    reject(Error('Archive worker stopped'));
  });
});

// Share downloads across tabs and frames. No worker exists while the
// playbook is idle. Bound the total retained data to three instrument-days.
export class TradeArchive{
  private readonly source:Source;
  private cache=new Map<string,Day>();
  private reading=new Map<string,SharedRead<Day>>();
  private queue=Promise.resolve();
  private disk?:DayCache;
  private diskQueue=Promise.resolve();
  private diskReads=new Map<string,Promise<Day|undefined>>();
  constructor(source:Source=fetchDay,disk?:DayCache){this.source=source;this.disk=disk;}
  private remember(key:string,day:Day){
    this.cache.delete(key);
    this.cache.set(key,day);
    if(this.cache.size>3)this.cache.delete(this.cache.keys().next().value!);
    return day;
  }
  async cached(id:string,start:number,signal:AbortSignal){
    signal.throwIfAborted();
    const key=id+'/'+start;
    const hit=this.cache.get(key);
    if(hit)return this.remember(key,hit);
    const disk=this.disk;
    if(!disk)return;
    let read=this.diskReads.get(key);
    if(!read){
      if(this.diskReads.size>=8)throw Error('Archive cache queue full');
      const [exchange,,symbol]=id.split(':');
      read=this.diskQueue.then(async()=>{
        const saved=await disk.read(exchange,symbol,start);
        if(saved)return this.remember(key,Object.assign(saved.day,{aggregated:saved.aggregated}));
      }).finally(()=>this.diskReads.delete(key));
      this.diskReads.set(key,read);
      this.diskQueue=read.then(()=>{},()=>{});
    }
    const result=await read;
    signal.throwIfAborted();
    return result;
  }
  async read(id:string,start:number,signal:AbortSignal,network?:AbortSignal){
    signal.throwIfAborted();
    const key=id+'/'+start;
    const hit=this.cache.get(key);
    if(hit)return this.remember(key,hit);
    if(this.disk){
      const cached=await this.cached(id,start,signal);
      if(cached)return cached;
      signal.throwIfAborted();
    }
    if(network?.aborted)throw new NetworkDisabled();
    let pending=this.reading.get(key);
    if(!pending||pending.cancelled){
      if(this.reading.size>=4)throw Error('Archive queue full');
      const [exchange,,symbol]=id.split(':');
      const job:SharedRead<Day>=new SharedRead(stop=>{
        const load=this.queue.then(async()=>{
          const active=AbortSignal.any([stop,AbortSignal.timeout(125000),...(network?[network]:[])]);
          active.throwIfAborted();
          const day=await this.source(exchange as Exchange,symbol,start,active);
          active.throwIfAborted();
          return this.remember(key,day);
        }).finally(()=>{if(this.reading.get(key)===job)this.reading.delete(key);});
        this.queue=load.then(()=>{},()=>{});
        return load;
      });
      this.reading.set(key,job);
      pending=job;
    }
    return pending.read(signal);
  }
}

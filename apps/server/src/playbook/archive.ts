import {Worker} from 'node:worker_threads';
import type {Exchange} from '../../../../packages/contracts/src/market.ts';
import {SharedRead} from '../market/shared-read.ts';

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
  constructor(source:Source=fetchDay){this.source=source;}
  async read(id:string,start:number,signal:AbortSignal,network?:AbortSignal){
    signal.throwIfAborted();
    const key=id+'/'+start;
    const cached=this.cache.get(key);
    if(cached){
      this.cache.delete(key);this.cache.set(key,cached);
      return cached;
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
          this.cache.set(key,day);
          if(this.cache.size>3)this.cache.delete(this.cache.keys().next().value!);
          return day;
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

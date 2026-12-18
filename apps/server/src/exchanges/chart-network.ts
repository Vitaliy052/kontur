import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {StreamTraffic} from './stream-traffic.ts';

const rate=64*1024,capacity=2*rate;
const metric=()=>({requests:0,bytes:0,errors:0,waitMs:0,elapsedMs:0});
type Job={background:boolean;estimate:number;start:()=>void};

// The browser can have several tabs. All exchange adapters share one limiter.
// Credits are estimates until the decoded body has actually been read.
export class ChartNetwork {
  private credits=capacity;
  private tokens=2;
  private updated=Date.now();
  private queue:Job[]=[];
  private active=0;
  private background=0;
  private timer?:NodeJS.Timeout;
  private stop=new AbortController();
  private cancelled=0;
  private rejected=0;
  private readonly since=Date.now();
  readonly streams=new StreamTraffic();
  readonly traffic={charts:metric(),background:metric(),oi:metric(),funding:metric(),liveOi:metric(),scanner:metric()};
  get signal(){return this.stop.signal;}
  setLocalOnly(value:boolean){
    if(value===this.signal.aborted)return;
    if(value){
      this.stop.abort();
      clearTimeout(this.timer);
    }else this.stop=new AbortController();
  }
  stats(){
    return {since:this.since,localOnly:this.signal.aborted,active:this.active,queued:this.queue.length,
      cancelled:this.cancelled,rejected:this.rejected,traffic:this.traffic,marketStream:this.streams.snapshot()};
  }
  private refill(){
    const now=Date.now(),seconds=Math.max(0,now-this.updated)/1000;
    this.updated=now;
    this.tokens=Math.min(2,this.tokens+seconds*3);
    this.credits=Math.min(capacity,this.credits+seconds*rate);
  }
  private pump(){
    clearTimeout(this.timer);
    if(this.signal.aborted)return;
    while(this.active<2&&this.queue.length){
      let index=this.queue.findIndex(job=>!job.background);
      if(index<0){
        if(this.background)return;
        index=0;
      }
      this.refill();
      const job=this.queue[index];
      const wait=Math.max((1-this.tokens)/3,(job.estimate-this.credits)/rate);
      if(wait>0){
        this.timer=setTimeout(()=>this.pump(),Math.ceil(wait*1000));
        return;
      }
      this.queue.splice(index,1);
      this.active++;
      if(job.background)this.background++;
      this.tokens--;
      this.credits-=job.estimate;
      job.start();
    }
  }
  acquire(signal:AbortSignal,background:boolean,estimate:number){
    signal.throwIfAborted();
    if(this.queue.length>=16){
      this.rejected++;
      throw Error('Очередь графиков заполнена');
    }
    estimate=Math.min(capacity,Math.max(1024,estimate));
    return new Promise<(bytes:number)=>void>((resolve,reject)=>{
      const job:Job={background,estimate,start:()=>{
        signal.removeEventListener('abort',cancel);
        resolve(bytes=>{
          this.active--;
          if(background)this.background--;
          if(signal.aborted)this.cancelled++;
          this.refill();
          this.credits=Math.min(capacity,this.credits+estimate-bytes);
          this.pump();
        });
      }};
      const cancel=()=>{
        this.cancelled++;
        this.queue.splice(this.queue.indexOf(job),1);
        reject(signal.reason);
        this.pump();
      };
      signal.addEventListener('abort',cancel,{once:true});
      this.queue.push(job);
      this.pump();
    });
  }
}

// Only counts public market data payloads, never private journal contents.
export const listingReads={requests:0,declaredBytes:0};

export function registerChartNetwork(app:FastifyInstance,network:ChartNetwork){
  const report=()=>({...network.stats(),listingReads});
  app.get('/api/chart-network',async()=>report());
  app.put('/api/chart-network',async(request,reply)=>{
    const value=z.object({localOnly:z.boolean()}).strict().safeParse(request.body);
    if(!value.success)return reply.code(400).send({error:'Укажите режим графиков'});
    network.setLocalOnly(value.data.localOnly);
    return report();
  });
}

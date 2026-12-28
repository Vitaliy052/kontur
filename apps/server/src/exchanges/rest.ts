import {setTimeout as sleep} from 'node:timers/promises';
import {listingReads,type ChartNetwork} from './chart-network.ts';

export class TemporaryRestError extends Error {}

// Keep the normal and historical OI lanes separate, but share the IP budget
// and exchange-mandated cooldown across all callers of the same host.
type Budget={pausedUntil:number;minute:number;used:number;next:number};
const hosts=new WeakMap<typeof fetch,Map<string,Budget>>();
const minuteMs=60_000;
const hostBudget=1000;

async function reserve(url:URL,weight:number,signal:AbortSignal,fetcher:typeof fetch) {
  let budgets=hosts.get(fetcher);
  if(!budgets) {budgets=new Map();hosts.set(fetcher,budgets);}
  let budget=budgets.get(url.host);
  if(!budget) {
    budget={pausedUntil:0,minute:0,used:0,next:0};
    budgets.set(url.host,budget);
  }
  for(;;) {
    signal.throwIfAborted();
    const now=Date.now(),minute=Math.floor(now/minuteMs);
    if(budget.minute!==minute) {
      budget.minute=minute;
      budget.used=0;
      budget.next=0;
    }
    const reset=(minute+1)*minuteMs;
    const until=Math.max(budget.pausedUntil,budget.next,budget.used+weight>hostBudget?reset:0);
    if(until>now) {
      await sleep(Math.min(until-now,minuteMs),undefined,{signal});
      continue;
    }
    budget.used+=weight;
    if(budget.used>=hostBudget*0.8) {
      budget.next=Math.min(reset,now+Math.ceil((reset-now)*weight/Math.max(1,hostBudget-budget.used)));
    }
    return budget;
  }
}

function account(budget:Budget,response:Response) {
  const now=Date.now();
  const used=Number(response.headers.get('x-mbx-used-weight-1m')??response.headers.get('x-mbx-used-weight'));
  if(Number.isFinite(used) && used>budget.used) {
    budget.used=used;
    if(used>=hostBudget*0.8) {
      const remaining=(budget.minute+1)*minuteMs-now;
      budget.next=Math.max(budget.next,now+Math.ceil(remaining/Math.max(1,hostBudget-used)));
    }
  }
  if(response.status===429||response.status===418){
    const retry=response.headers.get('retry-after');
    const ms=retry && /^\d+(\.\d+)?$/.test(retry) ? +retry*1000 : retry ? Date.parse(retry)-now : 0;
    budget.pausedUntil=Math.max(budget.pausedUntil,now+Math.max(30_000,Number.isFinite(ms)?ms:0));
  }
}

export async function listingFetch(input:string|URL,init:RequestInit&{signal:AbortSignal},fetcher:typeof fetch,weight=1) {
  const budget=await reserve(new URL(input),weight,init.signal,fetcher);
  listingReads.requests++;
  const response=await fetcher(input,init);
  listingReads.declaredBytes+=Number(response.headers.get('content-length'))||0;
  account(budget,response);
  return response;
}

export type ChartRequest={background?:boolean;purpose?:'oi'|'funding';onQueued?:()=>void;onDispatch?:(waitMs:number)=>void};
type Ticket={url:URL;weight:number;signal:AbortSignal;chart?:ChartRequest;
  resolve:(budget:Budget)=>void;reject:(reason:unknown)=>void};

export class RestClient {
  private next=0;
  private waiting:Ticket[]=[];
  private running=false;
  private burst=0;
  readonly base:string;
  readonly interval:number;
  private network?:ChartNetwork;
  constructor(base:string, weightPerMin:number,network?:ChartNetwork) {
    this.network=network;
    this.base=base;
    this.interval=60_000/weightPerMin;
  }
  private async dispatch() {
    this.running=true;
    try {
      while(this.waiting.length) {
        // Choose at dispatch time, after pacing. Give the scanner a turn
        // after three charts even if new visible panels keep arriving.
        if(this.next>Date.now()) {
          await sleep(this.next-Date.now(),undefined,{signal:this.waiting[0].signal}).catch(()=>{});
          continue;
        }
        const index=this.waiting.findIndex(t=>Boolean(t.chart&&!t.chart.background)===(this.burst<3));
        const [ticket]=this.waiting.splice(Math.max(0,index),1);
        try {
          const budget=await reserve(ticket.url,ticket.weight,ticket.signal,fetch);
          this.burst=ticket.chart&&!ticket.chart.background?this.burst+1:0;
          this.next=Date.now()+ticket.weight*this.interval;
          ticket.resolve(budget);
        } catch(error) {ticket.reject(error);}
      }
    } finally {this.running=false;}
  }
  private nextOiRetry=0;
  async get<T>(path:string,weight:number,signal:AbortSignal,chart?:ChartRequest):Promise<T> {
    const liveOi=!chart&&path.split('?',1)[0]==='/fapi/v1/openInterest';
    if(!liveOi)return this.attempt<T>(path,weight,signal,chart);
    try{return await this.attempt<T>(path,weight,signal,chart,5000);}
    catch(error){
      const cause=error instanceof TemporaryRestError?error.cause:undefined;
      const code=cause instanceof TypeError?(cause.cause as {code?:string})?.code:undefined;
      const timeout=cause instanceof DOMException&&cause.name==='TimeoutError';
      // Each retry is charged again. Limit extra traffic across all groups
      // sharing this venue client, and never retry HTTP errors or aborts.
      if(signal.aborted||Date.now()<this.nextOiRetry||
        (!timeout&&code!=='UND_ERR_CONNECT_TIMEOUT'&&code!=='ETIMEDOUT'))throw error;
      this.nextOiRetry=Date.now()+2000;
      return this.attempt<T>(path,weight,signal,chart,5000);
    }
  }
  private async attempt<T>(path:string,weight:number,signal:AbortSignal,chart?:ChartRequest,timeoutMs=12_000):Promise<T> {
    const url=new URL(path,this.base),queued=performance.now();
    const network=this.network;
    if(network&&chart)signal=AbortSignal.any([signal,network.signal,AbortSignal.timeout(25_000)]);
    signal.throwIfAborted();
    chart?.onQueued?.();
    const budget=await new Promise<Budget>((resolve,reject)=>{
      const abort=()=>{
        const index=this.waiting.indexOf(ticket);
        if(index!==-1)this.waiting.splice(index,1);
        reject(signal.reason);
      };
      const ticket:Ticket={url,weight,signal,chart,
        resolve:value=>{signal.removeEventListener('abort',abort);resolve(value);},
        reject:error=>{signal.removeEventListener('abort',abort);reject(error);}};
      signal.addEventListener('abort',abort,{once:true});
      this.waiting.push(ticket);
      if(!this.running)void this.dispatch();
    });
    const purpose=chart?(chart.purpose??(chart.background?'background':'charts')):
      url.pathname==='/fapi/v1/openInterest'?'liveOi':'scanner';
    const metric=network?.traffic[purpose];
    const estimate=purpose==='funding'?128*1024:1024+160*Number(url.searchParams.get('limit')??100);
    const release=network&&chart?await network.acquire(signal,!!chart.background,estimate):undefined;
    let bytes=0;
    const start=performance.now();
    function networkFailure(error:unknown):never {
      if(signal.aborted||!(error instanceof TypeError||error instanceof DOMException&&error.name==='TimeoutError')) throw error;
      const cause=error.cause as {code?:string}|undefined;
      throw new TemporaryRestError('REST '+url.pathname+' · '+(cause?.code??error.message),{cause:error});
    }
    try {
      signal.throwIfAborted();
      // Another response may have put this host on hold while we waited for UI credits.
      if(budget.pausedUntil>Date.now())throw new TemporaryRestError('REST 429 · пауза биржи');
      chart?.onDispatch?.(start-queued);
      if(metric){metric.requests++;metric.waitMs+=start-queued;}
      const timeout=AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]);
      const response=await fetch(url,{signal:timeout}).catch(networkFailure);
      account(budget,response);
      const readBody=async()=>{
        // Account partial responses too. A malformed endpoint cannot stream
        // unlimited data into an interactive chart request.
        if(!release||!response.body){
          const text=await response.text();
          bytes=Buffer.byteLength(text);
          return text;
        }
        const reader=response.body.getReader(),chunks:Uint8Array[]=[];
        try {
          for(;;){
            const {done,value}=await reader.read();
            if(done)break;
            bytes+=value.byteLength;
            if(bytes>2*1024*1024){
              await reader.cancel();
              throw Error('Превышен допустимый размер ответа биржи');
            }
            chunks.push(value);
          }
          return Buffer.concat(chunks).toString('utf8');
        }finally{reader.releaseLock();}
      };
      if(!response.ok) {
        if(response.status===403&&url.pathname.startsWith('/v5/')){
          // A Bybit IP ban must not turn into a rapid retry loop.
          const reason=await readBody().catch(()=>'');
          if(/access too frequent/i.test(reason))budget.pausedUntil=Math.max(budget.pausedUntil,Date.now()+600_000);
        }else await response.body?.cancel();
        const message='REST '+response.status+' · '+url.pathname;
        if(response.status>=500||[429,418].includes(response.status)||budget.pausedUntil>Date.now())throw new TemporaryRestError(message);
        throw Error(message);
      }
      const body=await readBody().catch(networkFailure);
      const value=JSON.parse(body);
      if(value?.retCode===10006){
        const reset=Number(response.headers.get('X-Bapi-Limit-Reset-Timestamp'));
        budget.pausedUntil=Math.max(budget.pausedUntil,Date.now()+30_000,Number.isFinite(reset)?reset:0);
        throw new TemporaryRestError('Bybit REST 10006 · '+url.pathname);
      }
      return value as T;
    }catch(error){
      if(metric&&!signal.aborted)metric.errors++;
      throw error;
    }finally{
      if(metric){metric.bytes+=bytes;metric.elapsedMs+=performance.now()-start;}
      release?.(bytes);
    }
  }
}

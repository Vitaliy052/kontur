import {setTimeout as sleep} from 'node:timers/promises';

export class TemporaryRestError extends Error {}

export class RestClient {
  private next=0;
  private pausedUntil=0;
  private tail:Promise<unknown>=Promise.resolve();
  readonly base:string;
  readonly interval:number;
  constructor(base:string, weightPerMin:number) {
    this.base=base;
    this.interval=60_000/weightPerMin;
  }
  async get<T>(path:string,weight:number,signal:AbortSignal):Promise<T> {
    const slot=this.tail.then(async ()=>{
      signal.throwIfAborted();
      while(Math.max(this.next,this.pausedUntil)>Date.now()) {
        await sleep(Math.max(this.next,this.pausedUntil)-Date.now(),undefined,{signal});
      }
      this.next=Date.now()+weight*this.interval;
    });
    this.tail=slot.catch(()=>{});
    await slot;
    const url=new URL(path,this.base);
    const timeout=AbortSignal.any([signal,AbortSignal.timeout(12_000)]);
    function networkFailure(error:unknown):never {
      if(signal.aborted||!(error instanceof TypeError||error instanceof DOMException&&error.name==='TimeoutError')) throw error;
      const cause=error.cause as {code?:string}|undefined;
      throw new TemporaryRestError('REST '+url.pathname+' · '+(cause?.code??error.message),{cause:error});
    }
    const response=await fetch(url,{signal:timeout}).catch(networkFailure);
    if(!response.ok) {
      if(response.status===429||response.status===418){
        const retry=response.headers.get('retry-after');
        const ms=retry && /^\d+(\.\d+)?$/.test(retry) ? +retry*1000 : retry ? Date.parse(retry)-Date.now() : 0;
        this.pausedUntil=Math.max(this.pausedUntil,Date.now()+Math.max(30_000,Number.isFinite(ms)?ms:0));
      }
      await response.body?.cancel();
      const message='REST '+response.status+' · '+url.pathname;
      if(response.status>=500||response.status===429||response.status===418) throw new TemporaryRestError(message);
      throw Error(message);
    }
    return response.json().catch(networkFailure) as Promise<T>;
  }
}

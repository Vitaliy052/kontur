import {recentWindow} from '../../../../packages/contracts/src/playbook.ts';
import {RestClient,TemporaryRestError} from '../exchanges/rest.ts';
import {SharedRead} from '../market/shared-read.ts';
import {addTrade} from './trades.ts';
import {NetworkDisabled} from './archive.ts';

type Trade={a:number;T:number;p:string;q:string};
type Read=(params:URLSearchParams,signal:AbortSignal)=>Promise<Trade[]>;

// Start with the requested time range. Further pages use only the inclusive
// aggregate ID so trades at the same millisecond never get skipped or doubled.
export async function collectRecent(symbol:string,from:number,before:number,signal:AbortSignal,read:Read){
  if(before<=from||before-from>recentWindow)throw Error('Invalid trade window');
  const data=new Float64Array((before-from)/1000*5);
  let next:number|undefined,last=from;
  for(let page=0;page<32;page++){
    const params=new URLSearchParams({symbol,limit:'1000'});
    if(next===undefined){
      params.set('startTime',String(from));params.set('endTime',String(before-1));
    }else params.set('fromId',String(next));
    const rows=await read(params,signal);
    signal.throwIfAborted();
    if(!Array.isArray(rows)||rows.length>1000||page>0&&!rows.length)throw Error('Missing aggregate trades');
    for(const row of rows){
      if(!Number.isSafeInteger(row.a)||!Number.isSafeInteger(row.T)||row.T<last||
        next!==undefined&&row.a!==next)throw Error('Discontinuous aggregate trades');
      if(row.T>=before)return data;
      if(!(Number(row.q)>0))throw Error('Invalid quantity');
      addTrade(data,Math.floor((row.T-from)/1000),Number(row.p),Number(row.p)*Number(row.q));
      next=row.a+1;last=row.T;
    }
    if(!page&&rows.length<1000)return data;
  }
  throw Error('Trade window too busy');
}

export class RecentBinance{
  private client:RestClient;
  private cache=new Map<string,Float64Array>();
  private pending=new Map<string,SharedRead<Float64Array>>();
  constructor(client:RestClient){this.client=client;}
  async read(id:string,from:number,before:number,signal:AbortSignal,network?:AbortSignal){
    signal.throwIfAborted();
    const key=[id,from,before].join('/');
    const cached=this.cache.get(key);
    if(cached)return cached;
    if(network?.aborted)throw new NetworkDisabled();
    let job=this.pending.get(key);
    if(!job||job.cancelled){
      if(this.pending.size>=4&&!job)throw Error('Trade queue full');
      const current:SharedRead<Float64Array>=new SharedRead(async stop=>{
        const active=AbortSignal.any([stop,AbortSignal.timeout(90000),...(network?[network]:[])]);
        try{
          const data=await collectRecent(id.split(':')[2],from,before,active,async(params,s)=>{
            const get=()=>this.client.get<Trade[]>('/fapi/v1/aggTrades?'+params,20,s,{background:true});
            try{return await get();}
            catch(error){
              if(!(error instanceof TemporaryRestError)||!error.cause||s.aborted)throw error;
              return get();
            }
          });
          this.cache.set(key,data);
          if(this.cache.size>256)this.cache.delete(this.cache.keys().next().value!);
          return data;
        }finally{
          if(this.pending.get(key)===current)this.pending.delete(key);
        }
      });
      this.pending.set(key,current);
      job=current;
    }
    return job.read(signal);
  }
}

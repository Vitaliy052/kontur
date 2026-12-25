import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import type {Adapter} from '../../apps/server/src/exchanges/adapter.ts';
import {chartBarSchema,type Bar} from '../../packages/contracts/src/market.ts';

const minute=60000, schema=chartBarSchema('1m');
export const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
export type Archive={symbol:string;from:number;until:number;bars:Bar[];gaps:number[][];sha256:string;received:string};
function valid(b:Bar){
  return schema.safeParse(b).success && b.final && b.quality==='complete' && +b.low>0 &&
    +b.low<=Math.min(+b.open,+b.close) && +b.high>=Math.max(+b.open,+b.close);
}
export async function archive(read:NonNullable<Adapter['loadChartBars']>,symbol:string,from:number,until:number,
  signal:AbortSignal,dir?:string):Promise<Archive>{
  signal.throwIfAborted();
  if(!/^[A-Z0-9]+USDT$/.test(symbol)||!(until>from)||from%minute||until%minute)throw Error('Invalid archive range');
  const path=dir&&join(dir,symbol+'-'+from+'-'+until+'.json');
  if(path){
    await mkdir(dir!,{recursive:true});
    const text=await readFile(path,'utf8').catch(err=>{if(err.code!=='ENOENT')throw err;});
    if(text){
      const saved:Archive=JSON.parse(text);
      if(saved.symbol!==symbol||saved.from!==from||saved.until!==until||digest(saved.bars)!==saved.sha256)throw Error('Invalid cache '+symbol);
      return saved;
    }
  }
  const slots=new Map<number,Bar|null>();
  let cursor=until;
  while(cursor>from){
    signal.throwIfAborted();
    const page=await read(symbol,cursor,Math.min(1000,(cursor-from)/minute),signal,'1m',{background:true});
    let oldest=cursor;
    for(const b of page){
      const t=b.openAt;
      if(t<from||t>=until||!Number.isSafeInteger(t)||t%minute)continue;
      oldest=Math.min(oldest,t);
      const old=slots.get(t);
      if(!valid(b)||old===null||old&&digest(old)!==digest(b))slots.set(t,null);
      else slots.set(t,b);
    }
    if(oldest===cursor)break;
    cursor=oldest;
  }
  const bars:Bar[]=[],gaps:number[][]=[];
  for(let t=from;t<until;t+=minute){
    const b=slots.get(t);
    if(b)bars.push(b);
    else if(gaps.at(-1)?.[1]===t)gaps.at(-1)![1]+=minute;
    else gaps.push([t,t+minute]);
  }
  const result={symbol,from,until,bars,gaps,sha256:digest(bars),received:new Date().toISOString()};
  if(path&&!gaps.length)await writeFile(path,JSON.stringify(result),{flag:'wx'});
  return result;
}

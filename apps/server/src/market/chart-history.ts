import {bucket,frameBucket,frameMs,intervalMs} from '../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../packages/contracts/src/time.ts';
import type {Bar} from '../../../../packages/contracts/src/market.ts';
import type {ChartHistory} from '../../../../packages/contracts/src/wire.ts';

type PageSource=(before:number,limit:number)=>Promise<Bar[]>;
export type ArchiveSource=(id:string,before:number,limit:number)=>Promise<Bar[]>;
export type NativeChartSource=(id:string,before:number,limit:number,frame:ChartFrame)=>Promise<Bar[]>;

export async function loadChartPage(local:Bar[],options:{now:number;before?:number;limit:number;days:number;page?:PageSource}) {
  const current=bucket(options.now);
  const floor=Math.max(0,current-options.days*86400_000);
  const before=Math.min(options.before===undefined?current+intervalMs:bucket(options.before),current+intervalMs);
  const from=Math.max(floor,before-options.limit*intervalMs);
  const inside=(bar:Bar)=>bar.openAt>=from&&bar.openAt<before;
  const bars=new Map(local.filter(inside).map(bar=>[bar.openAt,bar]));
  const closedBefore=Math.min(current,before);
  const expected=Math.max(0,(closedBefore-from)/intervalMs);
  let known=0;
  let exhausted=false;
  for(const bar of bars.values()) if(bar.final&&bar.quality!=='partial'&&bar.openAt<closedBefore) known++;

  const history:ChartHistory={nextBefore:null};
  if(known<expected&&options.page) {
    try {
      const upstream=await options.page(closedBefore,expected);
      const closed=upstream.filter(bar=>bar.final&&bar.quality==='complete'&&bar.openAt<closedBefore);
      exhausted=closed.length<expected;
      for(const bar of closed) if(inside(bar)) {
        const cached=bars.get(bar.openAt);
        if(!cached||cached.quality==='partial'||!cached.final) bars.set(bar.openAt,bar);
      }
    } catch {
      history.unavailable=true;
    }
  }

  if(!exhausted&&from>floor&&bars.size) history.nextBefore=from;
  return {bars:[...bars.values()].sort((a,b)=>a.openAt-b.openAt),history};
}

export function limitArchiveRequests(load:ArchiveSource):ArchiveSource {
  const inFlight=new Map<string,Promise<Bar[]>>();
  return (id,before,limit)=>{
    const key=id+'|'+before+'|'+limit;
    const pending=inFlight.get(key);
    if(pending) return pending;
    if(inFlight.size>=4) return Promise.reject(Error('Слишком много запросов истории'));
    const result=load(id,before,limit).finally(()=>inFlight.delete(key));
    inFlight.set(key,result);
    return result;
  };
}

export async function loadNativeChartPage(options:{now:number;before?:number;limit:number;days:number;frame:ChartFrame;page?:PageSource}) {
  const {frame,now}=options;
  const step=frameMs(frame);
  const floor=Math.max(0,frameBucket(now-options.days*86_400_000,frame));
  let before=Math.min(options.before??Infinity,frameBucket(now,frame)+step);
  before=frameBucket(before,frame);
  const from=Math.max(floor,before-options.limit*step);
  const bars:Bar[]=[];
  const history:ChartHistory={nextBefore:null};
  if(!options.page) return {bars,history};
  let cursor=before;
  while(cursor>from) {
    const count=Math.min(500,(cursor-from)/step);
    try {
      const batch=(await options.page(cursor,count)).filter(bar=>bar.openAt<cursor);
      bars.push(...batch.filter(bar=>bar.openAt>=from));
      if(batch.length<count) break;
      cursor-=count*step;
    } catch {
      history.unavailable=true;
      break;
    }
  }
  if(cursor===from&&from>floor&&bars.length) history.nextBefore=from;
  return {bars:[...new Map(bars.map(bar=>[bar.openAt,bar])).values()].sort((a,b)=>a.openAt-b.openAt),history};
}

export function queueNativeRequests(load:NativeChartSource):NativeChartSource {
  const waiting:(()=>void)[]=[];
  const pending=new Map<string,Promise<Bar[]>>();
  const cache=new Map<string,{bars:Bar[];expires:number}>();
  let active=0;
  return (id,before,limit,frame)=>{
    const key=[id,frame,before,limit].join('|');
    const hit=cache.get(key);
    if(hit&&Date.now()<hit.expires) return Promise.resolve(hit.bars);
    const existing=pending.get(key);
    if(existing) return existing;
    if(pending.size>=32) return Promise.reject(Error('Слишком много запросов истории'));
    const result=new Promise<Bar[]>((resolve,reject)=>{
      const run=()=>{
        active++;
        void Promise.resolve().then(()=>load(id,before,limit,frame)).then(bars=>{
          cache.set(key,{bars,expires:Date.now()+3000});
          if(cache.size>128) cache.delete(cache.keys().next().value!);
          resolve(bars);
        },reject).finally(()=>{
          pending.delete(key);
          active--;
          waiting.shift()?.();
        });
      };
      if(active<4) run();
      else waiting.push(run);
    });
    pending.set(key,result);
    return result;
  };
}

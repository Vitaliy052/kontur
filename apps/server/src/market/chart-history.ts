import {bucket,frameBucket,frameMs,intervalMs} from '../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../packages/contracts/src/time.ts';
import type {Bar} from '../../../../packages/contracts/src/market.ts';
import type {ChartHistory} from '../../../../packages/contracts/src/wire.ts';
import {SharedChartHistory,HistoryUnavailable} from './shared-chart-history.ts';
import {SharedRead} from './shared-read.ts';
import {missingRanges} from './chart-ranges.ts';
import {preferChartBar} from '../../../../packages/contracts/src/chart-bars.ts';

type PageSource=(before:number,limit:number)=>Promise<Bar[]>;
export type ArchiveSource=(id:string,before:number,limit:number,signal?:AbortSignal)=>Promise<Bar[]>;
export type NativeChartSource=((id:string,before:number,limit:number,frame:ChartFrame,signal?:AbortSignal,view?:{fixed?:boolean}&import('../exchanges/rest.ts').ChartRequest)=>Promise<Bar[]>) & {
  asOf?:(id:string,before:number,limit:number,frame:ChartFrame)=>number|undefined;
  peek?:(id:string,before:number,limit:number,frame:ChartFrame)=>Bar[];
  invalidate?:(id:string,from?:number,to?:number,frame?:ChartFrame)=>void;
  stats?:()=>unknown;
};

export function sharedNativeRequests(load:NativeChartSource,network?:{signal:AbortSignal}):NativeChartSource {
  if(process.env.SHARED_CHART_HISTORY==='0')return queueNativeRequests(load,network);
  const cache=new SharedChartHistory(load,{network,maxPending:network?16:undefined});
  return Object.assign(cache.read.bind(cache),{peek:cache.peek.bind(cache),asOf:cache.asOf.bind(cache),invalidate:cache.invalidate.bind(cache),stats:cache.stats.bind(cache)});
}

export async function loadChartPage(local:Bar[],options:{now:number;before?:number;limit:number;days:number;page?:PageSource}) {
  const current=bucket(options.now);
  const floor=Math.max(0,current-options.days*86400_000);
  const before=Math.min(options.before===undefined?current+intervalMs:bucket(options.before),current+intervalMs);
  const from=Math.max(floor,before-options.limit*intervalMs);
  const inside=(bar:Bar)=>bar.openAt>=from&&bar.openAt<before;
  const bars=new Map(local.filter(inside).map(bar=>[bar.openAt,bar]));
  const closedBefore=Math.min(current,before);
  const missing:number[]=[];
  for(let t=from;t<closedBefore;t+=intervalMs){
    const bar=bars.get(t);
    if(!bar?.final||bar.quality==='partial')missing.push(t);
  }
  let exhausted=false;

  const history:ChartHistory={nextBefore:null};
  if(missing.length&&!options.page) history.unavailable=true;
  if(options.page)for(const {start,end} of missingRanges(missing,intervalMs)){
    try {
      const count=(end-start)/intervalMs;
      const upstream=await options.page(end,count);
      const closed=upstream.filter(bar=>bar.final&&bar.quality!=='partial'&&bar.openAt>=start&&bar.openAt<end);
      if(start===from&&closed.length<count)exhausted=true;
      for(const bar of closed) if(inside(bar)) {
        const cached=bars.get(bar.openAt);
        if(!cached||cached.quality==='partial'||!cached.final) bars.set(bar.openAt,bar);
      }
    } catch(error) {
      if(error instanceof HistoryUnavailable)for(const bar of error.bars)if(inside(bar))bars.set(bar.openAt,preferChartBar(bars.get(bar.openAt),bar));
      history.unavailable=true;
      break;
    }
  }

  if(from>floor&&bars.size) history.nextBefore=exhausted?Math.min(...bars.keys()):from;
  return {bars:[...bars.values()].sort((a,b)=>a.openAt-b.openAt),history};
}

export function limitArchiveRequests(load:ArchiveSource):ArchiveSource {
  const queued=queueNativeRequests((id,before,limit)=>load(id,before,limit));
  return (id,before,limit)=>queued(id,before,limit,'3m');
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
  if(!options.page) return {bars,history:{...history,unavailable:true}};
  let cursor=before;
  while(cursor>from) {
    const count=Math.min(500,(cursor-from)/step);
    try {
      const batch=(await options.page(cursor,count)).filter(bar=>bar.openAt<cursor);
      bars.push(...batch.filter(bar=>bar.openAt>=from));
      if(batch.length<count) {
        cursor=bars[0]?.openAt??cursor;
        break;
      }
      cursor-=count*step;
    } catch(error) {
      if(error instanceof HistoryUnavailable)bars.push(...error.bars.filter(bar=>bar.openAt>=from&&bar.openAt<cursor));
      history.unavailable=true;
      break;
    }
  }
  if(bars.length&&from>floor) history.nextBefore=cursor===from?from:Math.min(...bars.map(b=>b.openAt));
  if(options.before===undefined&&bars.length) history.asOf=now;
  return {bars:[...new Map(bars.map(bar=>[bar.openAt,bar])).values()].sort((a,b)=>a.openAt-b.openAt),history};
}

export function queueNativeRequests(load:NativeChartSource,network?:{signal:AbortSignal}):NativeChartSource {
  const waiting:(()=>void)[]=[];
  const pending=new Map<string,SharedRead<Bar[]>>();
  const cache=new Map<string,{bars:Bar[];expires:number}>();
  let active=0;
  return async (id,before,limit,frame,signal,view)=>{
    signal?.throwIfAborted();
    const key=[id,frame,before,limit].join('|');
    const hit=cache.get(key);
    if(hit&&Date.now()<hit.expires) return Promise.resolve(hit.bars);
    network?.signal.throwIfAborted();
    const existing=pending.get(key);
    if(existing&&!existing.cancelled) return existing.read(signal);
    if(pending.size>=32) return Promise.reject(Error('Слишком много запросов истории'));
    const result=new SharedRead<Bar[]>(controller=>new Promise<Bar[]>((resolve,reject)=>{
      const stop=network?AbortSignal.any([controller,network.signal]):controller;
      const cancel=()=>{
        const index=waiting.indexOf(run);
        if(index!==-1)waiting.splice(index,1);
        reject(stop.reason);
      };
      const run=()=>{
        stop.removeEventListener('abort',cancel);
        active++;
        void Promise.resolve().then(()=>{
          stop.throwIfAborted();
          return load(id,before,limit,frame,stop,view);
        }).then(bars=>{
          if(stop.aborted)return reject(stop.reason);
          if(before<=frameBucket(Date.now(),frame)) {
            cache.set(key,{bars,expires:Date.now()+3000});
            if(cache.size>128) cache.delete(cache.keys().next().value!);
          }
          resolve(bars);
        },reject).finally(()=>{
          active--;
          waiting.shift()?.();
        });
      };
      if(active<4) run();
      else {
        stop.addEventListener('abort',cancel,{once:true});
        waiting.push(run);
      }
    }).finally(()=>{if(pending.get(key)===result)pending.delete(key);}));
    pending.set(key,result);
    return result.read(signal);
  };
}

import {bucket,intervalMs} from '../../../../packages/contracts/src/time.ts';
import type {Bar} from '../../../../packages/contracts/src/market.ts';
import type {ChartHistory} from '../../../../packages/contracts/src/wire.ts';

type PageSource=(before:number,limit:number)=>Promise<Bar[]>;
export type ArchiveSource=(id:string,before:number,limit:number)=>Promise<Bar[]>;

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

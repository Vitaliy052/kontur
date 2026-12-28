import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import type {SourceState} from '../../packages/contracts/src/market.ts';
import type {DensityFeed,DensityConfig} from '../../packages/contracts/src/density.ts';
import type {MarketMetrics} from '../../apps/server/src/ops/metrics.ts';
import type {Observation} from '../../apps/server/src/market/density/observations.ts';
import {densityOutcomes} from './density-outcomes.ts';

export type Sample={
  start:number;end:number;now:number;cores:number;cpu:NodeJS.CpuUsage;heap:number;
  version:number;config?:DensityConfig;metrics:ReturnType<MarketMetrics['snapshot']>;
  transport?:{paired?:Record<string,number>;traffic?:{active:number;frameBytes:number;perSecond:number}};
  sources:Partial<Record<'binance'|'bybit',Pick<SourceState,'state'|'selected'|'ready'|'active'>&{unavailable:number}>>;
  feed?:DensityFeed;withoutMaker?:string[];observations?:Observation[];
};
type Point={
  time:number;sec:number;state?:DensityFeed['state'];ready:number;selected:number;checked:number;
  ranked:number;priority?:number;shallow:number;pending:number;cpu?:number;rss:number;heap:number;
  binance?:SourceState['state'];bybit?:SourceState['state'];unavailableB?:number;unavailableY?:number;
  open?:number;groups?:number;reconnects?:number;gaps?:number;visible:number;hidden:number;
  control:number|null;blocked:number|null;workerCpu?:number;frames?:number;bytes?:number;lag:number|null;
};
const maker=new Set(['mirror','mirrorMemory','ladder','following']);
const round=(n:number)=>Math.round(n*100)/100;
function stats(values:number[]){
  if(!values.length)return null;
  const sorted=values.slice().sort((a,b)=>a-b);
  const pct=(p:number)=>round(sorted[Math.ceil(sorted.length*p)-1]);
  return {min:round(sorted[0]),mean:round(sorted.reduce((sum,n)=>sum+n,0)/sorted.length),
    median:pct(.5),p95:pct(.95),max:pct(1)};
}
export function marketAnalysis(){
  const outcomes=densityOutcomes();
  const prices=new Map<string,Set<string>>(),episodes=new Map<string,Set<string>>();
  const examples=new Map<string,{time:number;instrument:string;side:string;price:number;amount:number;distance:number;score:number;maxDistance?:number;reason:string}>();
  const allReady=new Set<string>(),allSelected=new Set<string>();
  const observed=new Set<number>();
  const timeline:Point[]=[];
  // Use the first fully subscribed sample on each venue. A live socket
  // alone doesn't mean that all of its instruments have finished warming.
  type QueuePoint={sec:number;covered:boolean;dropped:number;depth:number;ageMs:number};
  const queues:{binance:QueuePoint[];bybit:QueuePoint[]}={binance:[],bybit:[]};
  const queueReport=(points:QueuePoint[])=>{
    const first=points.findIndex(p=>p.covered);
    const after=first<0?[]:points.slice(first);
    return {
      initialCoverageSec:after[0]?.sec??null,
      droppedThroughCoverage:after[0]?.dropped??null,
      droppedAfterCoverage:after.length?after.at(-1)!.dropped-after[0].dropped:null,
      incompleteAfterCoverage:after.length?after.filter(p=>!p.covered).length:null,
      depth:stats(after.map(p=>p.depth)),ageMs:stats(after.map(p=>p.ageMs)),
    };
  };
  const issues=new Map<number,string>();
  const settings:{version:number;config:DensityConfig}[]=[];
  let first:Sample|undefined,previous:Sample|undefined,finish:number|undefined,skipped=0;
  let diffs=0,comparisons=0,firstBoth:number|undefined;
  const signals=(name:string,id:string)=>{
    if(!prices.has(name)){prices.set(name,new Set());episodes.set(name,new Set());}
    prices.get(name)!.add(id.substring(0,id.lastIndexOf('/')));
    episodes.get(name)!.add(id);
  };
  return {add(r:Sample|{finished:number;skipped:number}){
    if('finished' in r){finish=r.finished;skipped=r.skipped;return;}
    first??=r;
    if(r.start!==first.start||previous&&r.now<previous.now)throw Error('Use one chronological sample file');
    outcomes.add(r);
    if(r.config)settings.push({version:r.version,config:r.config});
    const p=previous,d=r.feed,h=d?.health,b=r.sources.binance,y=r.sources.bybit;
    for(const venue of ['binance','bybit'] as const){
      const source=r.sources[venue],queue=r.metrics[venue]?.queue;
      if(queue)queues[venue].push({sec:round((r.now-r.start)/1000),
        covered:source?.state==='live'&&source.unavailable===0,
        dropped:queue.dropped,depth:queue.depth,ageMs:queue.ageMs});
    }
    const cpu=p&&r.now>p.now?(r.cpu.user+r.cpu.system-p.cpu.user-p.cpu.system)/(r.now-p.now)/10/r.cores:undefined;
    if(h?.lastIssue&&h.lastIssueAt)issues.set(h.lastIssueAt,h.lastIssue);
    const both=b?.state==='live'&&y?.state==='live';
    if(both)firstBoth??=r.now;
    const control=new Set(r.withoutMaker);
    const live=new Set(d?.levels.map(l=>l.id));
    const comparing=!!d&&r.withoutMaker!==undefined;
    const diff=comparing&&(control.size!==live.size||[...control].some(id=>!live.has(id)));
    if(d){
      for(const s of d.ready)allReady.add(s);
      for(const s of d.selected)allSelected.add(s);
      if(comparing&&!observed.has(d.asOf)){
        observed.add(d.asOf);comparisons++;
        if(diff)diffs++;
        for(const id of control)signals('control',id);
        for(const l of [...d.hidden,...d.levels]){
          const reason='reason' in l?l.reason:'visible';
          signals(reason,l.id);
          if(maker.has(reason))signals('maker',l.id);
          if(reason==='visible'&&!control.has(l.id))signals('replacement',l.id);
          const blocked=control.has(l.id)&&!live.has(l.id);
          if(blocked)signals('blocked',l.id);
          const key=(blocked?'blocked':reason)+'/'+l.id;
          if(!examples.has(key))examples.set(key,{time:d.asOf,instrument:l.instrument.split(':')[2],price:l.price,
            amount:round(l.amount),side:l.side,score:l.score,distance:l.distance,maxDistance:l.reach?.maxDistance,
            reason:blocked?'blocked/'+reason:reason});
        }
      }
    }
    timeline.push({time:r.now,sec:round((r.now-r.start)/1000),state:d?.state,ready:d?.ready.length??0,selected:d?.selected.length??0,
      checked:d?.checked??0,ranked:d?.ranked??0,priority:d?.priority,shallow:d?.shallow.length??0,pending:d?.pending??0,
      cpu:cpu===undefined?undefined:round(cpu),rss:round(r.metrics.rssBytes/1048576),heap:round(r.heap/1048576),
      binance:b?.state,bybit:y?.state,unavailableB:b?.unavailable,unavailableY:y?.unavailable,
      open:h?.open,groups:h?.groups,reconnects:h?.reconnects,gaps:h?.gaps,visible:live.size,hidden:d?.hidden.length??0,
      control:comparing?control.size:null,blocked:comparing?[...control].filter(id=>!live.has(id)).length:null,
      workerCpu:h?.threadCpuUs,frames:h?.messages,bytes:h?.bytes,lag:p?r.now-p.now:null});
    previous=r;
  },result(){
    if(!first||!previous)throw Error('No samples');
    const start=first.start,last=previous;
    const stable=timeline.filter(t=>t.time>=last.now-300000);
    const target=settings.at(-1)?.config.limit;
    const full=timeline.find(t=>t.ready===target);
    const bothAt=firstBoth??Infinity;
    const after=timeline.filter(t=>t.time>=bothAt);
    const describe=(rows:typeof timeline)=>{
      const a=rows[0],z=rows.at(-1)!;
      return {samples:rows.length,cpu:stats(rows.flatMap(t=>t.cpu??[])),rss:stats(rows.map(t=>t.rss)),
        heap:stats(rows.map(t=>t.heap)),ready:stats(rows.map(t=>t.ready)),selected:stats(rows.map(t=>t.selected)),
        atLimit:rows.filter(t=>t.ready===target).length,shallow:stats(rows.map(t=>t.shallow)),
        processCpu:rows===timeline&&last.now>first!.now?round((last.cpu.user+last.cpu.system-first!.cpu.user-first!.cpu.system)/(last.now-first!.now)/10/last.cores):undefined,
        workerCpu:a.workerCpu!==undefined&&z.workerCpu!==undefined&&z.time>a.time?round((z.workerCpu-a.workerCpu)/(z.time-a.time)/10/last.cores):undefined};
    };
    const {summary,details}=outcomes.result();
    return {start,until:last.now,finish,skipped,plannedEnd:last.end,cores:last.cores,settings,comparisons,diffs,
      queues:{binance:queueReport(queues.binance),bybit:queueReport(queues.bybit)},
      outcomes:summary,episodes:details,
      unique:Object.fromEntries([...prices].map(([key,v])=>[key,{prices:v.size,episodes:episodes.get(key)!.size}])),
      selectedUnique:allSelected.size,readyUnique:allReady.size,firstBothSec:firstBoth?round((firstBoth-start)/1000):null,
      firstBook:timeline.find(t=>t.ready)?.sec,firstFull:full?.sec,issues:[...issues],
      afterFull:full?describe(timeline.filter(t=>t.time>=full.time)):undefined,
      afterBoth:{samples:after.length,binanceNotLive:after.filter(t=>t.binance!=='live').length,bybitNotLive:after.filter(t=>t.bybit!=='live').length,
        incompleteB:after.filter(t=>t.unavailableB).length,incompleteY:after.filter(t=>t.unavailableY).length},
      total:describe(timeline),lastFive:describe(stable),last:timeline.at(-1),health:last.feed?.health,sources:last.sources,
      metrics:last.metrics,transport:last.transport,examples:[...examples.values()],timeline};
  }};
}

if(import.meta.main){
  const path=process.argv[2];
  if(!path)throw Error('Specify output/market-<timestamp>.jsonl');
  const report=marketAnalysis();
  const input=createInterface({input:createReadStream(path),crlfDelay:Infinity});
  for await(const line of input)if(line)report.add(JSON.parse(line));
  const data=report.result();
  if(process.argv.includes('--full'))console.log(JSON.stringify(data));
  else{
    const {timeline,examples,settings,episodes,...summary}=data;
    console.log(JSON.stringify(summary,null,2));
  }
}

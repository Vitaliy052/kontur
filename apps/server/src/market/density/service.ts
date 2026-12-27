import {Worker} from 'node:worker_threads';
import {densityDefaults,isDensitySymbol,type DensityFeed,type DensityConfig} from '../../../../../packages/contracts/src/density.ts';
import type {Bar,Instrument,Trade} from '../../../../../packages/contracts/src/market.ts';
import type {Settings} from '../../../../../packages/contracts/src/settings.ts';
import {RestClient} from '../../exchanges/rest.ts';
import type {ChartNetwork} from '../../exchanges/chart-network.ts';
import type {NativeChartSource} from '../chart-history.ts';
import {natrFromMinutes} from '../instrument-metrics.ts';
import {distanceLimit} from './ranking.ts';
import {activity,broadActivity,rotate,Tape} from './selection.ts';
import type {BookReport,Command,Report,Snapshot,Target} from './book.ts';

type Options={rest:string;url:string;network?:ChartNetwork;native:NativeChartSource;
  natr?:(id:string,before:number,value:number|null)=>number|null;
  minutes?:(id:string)=>readonly Bar[]|undefined};
const empty=():BookReport=>({ready:[],shallow:[],levels:[],hidden:[],asOf:0});
export class DensityService{
  private options:Options;
  private rest:RestClient;
  private config=densityDefaults;
  private instruments=new Map<string,Instrument>();
  private tapes=new Map<string,Tape>();
  private selected=new Map<string,number>();
  private previousTargets=new Map<string,{target:Target;at:number;qualifiedAt:number}>();
  private worker?:Worker;
  private abort=new AbortController();
  private incoming=empty();
  private pending=new Map<string,number>();
  private reading=new Map<string,AbortController>();
  private historyRetry=new Map<string,number>();
  private next=0;
  private retry=0;
  private ranked=0;
  private priority=0;
  private checked=0;
  private catalogAt=0;
  private lastTick=Date.now();
  private waitingSince?:number;
  private state:DensityFeed['state']='warming';
  private fallback=new Map<string,Bar[]>();
  private loading=false;
  constructor(options:Options){
    this.options=options;
    this.rest=new RestClient(options.rest,600,options.network);
  }
  catalogue(items:Instrument[],now:number){
    this.instruments=new Map(items.filter(item=>isDensitySymbol(item.symbol)).map(item=>[item.symbol,item]));
    for(const symbol of this.previousTargets.keys())if(!this.instruments.has(symbol))this.previousTargets.delete(symbol);
    for(const id of this.tapes.keys())if(!this.instruments.has(id.split(':')[2]))this.reset(id);
    this.catalogAt=now;
    if(!this.selected.size)this.next=0;
  }
  observe(t:Trade){
    if(!this.config.enabled||!t.instrumentId.startsWith('binance:'))return;
    const symbol=t.instrumentId.split(':')[2];
    if(!this.instruments.has(symbol))return;
    let tape=this.tapes.get(t.instrumentId);
    if(!tape){tape=new Tape();this.tapes.set(t.instrumentId,tape);}
    tape.observe(t,this.selected.has(symbol));
  }
  reset(id:string){
    this.tapes.delete(id);this.fallback.delete(id);this.historyRetry.delete(id);
    if(this.selected.delete(id.split(':')[2]))this.next=0;
  }
  private post(command:Command){this.worker?.postMessage(command);}
  sampleUntil=0;
  sampleObservations(asOf:number){
    if(this.incoming.asOf!==asOf)return;
    return this.incoming.observations?.filter(row=>this.selected.has(row.id.split('/')[0].split(':')[2]));
  }
  sampleControl(asOf:number){
    if(this.incoming.asOf!==asOf)return;
    return this.incoming.withoutMaker?.filter(id=>this.selected.has(id.split('/')[0].split(':')[2]));
  }
  private launch(){
    const worker=this.worker=new Worker(new URL('./worker.ts',import.meta.url),{workerData:{url:this.options.url,sampleUntil:this.sampleUntil},execArgv:[]});
    worker.on('message',(event:Report)=>{
      if(worker!==this.worker)return;
      if(event.kind==='report')this.incoming=event.data;
      else if(event.kind==='read'){
        this.pending.set(event.symbol,event.token);
        this.snapshot();
      }else if(this.pending.get(event.symbol)===event.token)this.pending.delete(event.symbol);
      else this.reading.get(event.symbol+'/'+event.token)?.abort();
    });
    worker.on('error',error=>console.error('Поток стаканов Binance',error.message));
    worker.on('exit',()=>{
      if(worker!==this.worker)return;
      this.close();this.retry=Date.now()+10000;
    });
  }
  close(){
    this.previousTargets.clear();
    const w=this.worker;this.worker=undefined;
    this.abort.abort();this.abort=new AbortController();
    this.reading.clear();this.pending.clear();this.incoming=empty();this.selected.clear();this.next=0;
    if(w)void w.terminate();
  }
  private snapshot(){
    // RestClient still paces outbound requests against the shared host budget.
    while(this.reading.size<3&&this.pending.size){
      const [symbol,token]=this.pending.entries().next().value!;
      this.pending.delete(symbol);
      if(this.selected.has(symbol))void this.readSnapshot(symbol,token);
    }
  }
  private async readSnapshot(symbol:string,token:number){
    const key=symbol+'/'+token;
    const controller=new AbortController();
    this.reading.set(key,controller);
    const signal=AbortSignal.any([this.abort.signal,controller.signal]);
    try{
      const depth=this.config.depth;
      const data=await this.rest.get<Snapshot>('/fapi/v1/depth?symbol='+encodeURIComponent(symbol)+'&limit='+depth,
        depth===100?5:depth===500?10:20,AbortSignal.any([signal,AbortSignal.timeout(24000)]),{background:true});
      if(!signal.aborted)this.post({kind:'snapshot',symbol,token,data});
    }catch{if(!signal.aborted)this.post({kind:'snapshot',symbol,token});}
    finally{
      if(this.reading.get(key)===controller){
        this.reading.delete(key);
        this.snapshot();
      }
    }
  }
  // With formations disabled, use the same shared history cache and the same background budget.
  private backfill(now:number){
    if(this.loading||this.options.minutes)return;
    const before=Math.floor(now/60000)*60000;
    const item=[...this.instruments.values()].filter(i=>now>=(this.historyRetry.get(i.id)??0)&&Number(i.turnover24h)>=this.config.day&&
      (this.fallback.get(i.id)?.at(-1)?.openAt??0)<before-60000)
      .sort((a,b)=>(this.fallback.get(a.id)?.at(-1)?.openAt??0)-(this.fallback.get(b.id)?.at(-1)?.openAt??0))[0];
    if(!item)return;
    this.loading=true;
    const signal=this.abort.signal;
    void this.options.native(item.id,before,485,'1m',AbortSignal.any([signal,AbortSignal.timeout(20000)]),{background:true}).then(bars=>{
      if(signal.aborted)return;
      if(!bars.length||bars.at(-1)!.openAt<before-60000)throw Error('Missing latest minute');
      this.fallback.set(item.id,bars);this.historyRetry.delete(item.id);
    }).catch(()=>{if(!signal.aborted)this.historyRetry.set(item.id,now+60000);}).finally(()=>{this.loading=false;});
  }
  private pick(now:number,c:DensityConfig){
    const ranked=[],extra=[],available=new Set<string>();
    let warming=false;
    this.checked=0;
    for(const item of this.instruments.values()){
      const tape=this.tapes.get(item.id);
      if(!tape||now-tape.last>30000)continue;
      if(now-tape.start<60000){warming=true;continue;}
      available.add(item.symbol);
      const bars=this.options.minutes?.(item.id)??this.fallback.get(item.id);
      const latest=bars?.at(-1)?.openAt;
      const complete=bars&&latest!==undefined&&latest>=now-125000&&bars.length>=30&&
        (!c.natr||bars.length>=480+((latest/60000+1)%5));
      if(!complete&&c.scope==='strict')continue;
      this.checked++;
      const candidate=complete?activity(item,bars,tape,now,c):undefined;
      if(candidate)ranked.push(candidate);
      else{
        const other=broadActivity(item,bars,tape,now,c);
        if(other)extra.push(other);
      }
    }
    this.priority=ranked.length;
    this.ranked=ranked.length+extra.length;
    const order=[...ranked.sort((a,b)=>b.score-a.score),...extra.sort((a,b)=>b.score-a.score)];
    this.selected=rotate(order.map(i=>i.symbol),this.selected,available,now,c,c.scope==='wide'?this.priority:0);
    // A brief silence pauses a book, but must not erase the user's remaining
    // grace period. A fresh, mature tape and a genuinely free slot are required.
    for(const [symbol,prior] of this.previousTargets){
      if(this.selected.size>=c.limit)break;
      if(!this.selected.has(symbol)&&available.has(symbol)&&now-prior.at<=90000&&now-prior.qualifiedAt<c.graceMin*60000)
        this.selected.set(symbol,prior.qualifiedAt);
    }
    // The first handful of instruments can mature seconds before the rest.
    // Fill empty slots during warm-up without accelerating a full roster's rotation.
    const fill=!this.selected.size||((warming||this.previousTargets.size>0)&&this.selected.size<c.limit);
    this.next=now+(fill?Math.min(10,c.rotationSec):c.rotationSec)*1000;
  }
  private volatility(id:string,now:number){
    const before=Math.floor(now/300000)*300000;
    const cached=this.options.natr?.(id,before,null);
    if(cached!=null)return cached;
    const bars=this.options.minutes?.(id)??this.fallback.get(id);
    const value=bars&&bars.length>=480&&bars.at(-1)!.openAt>=before-60000?natrFromMinutes(bars,before):null;
    if(value!==null)return this.options.natr?.(id,before,value)??value;
    return this.options.natr?.(id,before-300000,null)??null;
  }
  tick(settings:Settings,now:number){
    this.lastTick=now;
    const c=settings.density??densityDefaults;
    if(this.config!==c){
      if(this.config.depth!==c.depth)this.close();
      const selectionKeys=['scope','minuteTurnover','minuteTrades','limit','rotationSec','graceMin','day','quarter','natr','quality','pins'] as const;
      if(selectionKeys.some(key=>JSON.stringify(this.config[key])!==JSON.stringify(c[key]))){
        this.next=0;this.selected.clear();this.previousTargets.clear();
      }
      this.config=c;
    }
    if(!settings.exchanges.includes('binance')||!c.enabled||this.options.network?.signal.aborted||!this.catalogAt){
      this.waitingSince=undefined;
      this.state=!c.enabled||!settings.exchanges.includes('binance')?'off':this.options.network?.signal.aborted?'local':'warming';
      if(this.worker||this.loading)this.close();
      this.tapes.clear();this.checked=0;this.ranked=0;this.priority=0;
      return;
    }
    this.backfill(now);
    // Freeze selection during catalogue outages while existing streams remain fresh.
    if(now>=this.next&&now-this.catalogAt<=900000)this.pick(now,c);
    const targets:Target[]=[];
    for(const [symbol,qualifiedAt] of this.selected){
      const i=this.instruments.get(symbol),tape=i&&this.tapes.get(i.id);
      if(!i||!tape||now-tape.last>30000){this.selected.delete(symbol);this.next=Math.min(this.next,now+1000);continue;}
      const {bid,ask}=tape.read(now,c.flowMinutes);
      const reach=c.adaptiveDistance?distanceLimit(c,this.volatility(i.id,now),tape.rangePct(now,c.rangeMinutes)):undefined;
      const target={symbol,reach,tick:Number(i.tickSize),flow:{bid,ask,fills:tape.take()}};
      targets.push(target);
      this.previousTargets.set(symbol,{at:now,qualifiedAt,target:{...target,flow:{bid,ask,fills:[]}}});
    }
    if(targets.length&&!this.worker&&now>=this.retry)this.launch();
    if(this.worker){
      // Depth has its own sequence and connection. Preserve it in spare slots
      // during trade recovery, without ranking it or replaying old fills.
      for(const [symbol,{target,at}] of this.previousTargets){
        if(this.selected.has(symbol))continue;
        if(targets.length>=c.limit||now-at>90000||!this.instruments.has(symbol)){
          this.previousTargets.delete(symbol);continue;
        }
        targets.push({...target,paused:true});
      }
      this.post({kind:'targets',config:c,targets});
      void this.snapshot();
    }
    this.state=this.selected.size?'live':this.checked?'empty':'warming';
    if(!this.selected.size||this.hasFreshBook(now))this.waitingSince=undefined;
    else this.waitingSince??=now;
  }
  private hasFreshBook(now:number){
    return now-this.incoming.asOf<4000&&this.incoming.ready.some(symbol=>this.selected.has(symbol));
  }
  diagnostic(now:number){
    const reportAt=this.incoming.asOf||null;
    if(this.state==='off'||this.state==='local')return {status:this.state,reportAt};
    const fresh=this.hasFreshBook(now);
    const waitingMs=this.waitingSince===undefined||fresh?0:now-this.waitingSince;
    // A worker can report every second while none of its books is usable.
    const stalled=now-this.lastTick>60_000||waitingMs>=60_000;
    const status=stalled?'stalled':this.state==='live'&&!fresh?'reconnecting':this.state;
    return {status,reportAt,waitingMs};
  }
  list(now:number):DensityFeed{
    const live=now-this.incoming.asOf<4000?this.incoming:empty();
    const ready=live.ready.filter(s=>this.selected.has(s));
    const catalogueStale=!!this.catalogAt&&now-this.catalogAt>900000;
    const state=this.state==='live'?(!ready.length?'reconnecting':ready.length<this.selected.size||catalogueStale?'partial':'live'):
      catalogueStale&&this.state==='empty'?'warming':this.state;
    const pending=this.pending.size+this.reading.size;
    return {state,health:live.health,asOf:live.asOf||now,catalogueStale,pending,ready,total:this.instruments.size,checked:this.checked,ranked:this.ranked,priority:this.priority,
      selected:[...this.selected.keys()],shallow:live.shallow.filter(s=>this.selected.has(s)),
      missingPins:this.config.pins.filter(s=>!this.instruments.has(s)),
      hidden:live.hidden.filter(l=>this.selected.has(l.instrument.split(':')[2])),
      levels:live.levels.filter(l=>this.selected.has(l.instrument.split(':')[2]))};
  }
}

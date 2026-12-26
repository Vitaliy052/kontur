import type {Bar,Instrument,Trade,Exchange} from '../../../../../packages/contracts/src/market.ts';
import {passesLineFilters,swing,trendDefaults,type LineFilters,type Formation,type FormationList,type Trend,type TrendLeg} from '../../../../../packages/contracts/src/formations.ts';
import type {NativeChartSource} from '../chart-history.ts';
import {advanceDetector,newDetector} from './detector.ts';
import {Minutes} from './minutes.ts';
import {priceAt,direction} from './geometry.ts';
import {collectContacts} from './contacts.ts';
import {quality} from './quality.ts';
import {liquidMinutes} from './liquidity.ts';
import {detectTrend} from './trend.ts';
import {depth,TrendSightings} from './trend-sightings.ts';

const minute=60000;
// Turnover and score filters are per browser. Limit computation to the subscribed market.
const profile={...swing,minTurnoverDay:0,minTurnover15:0,minScore:0,maxPercent:3};
function stream(id:string,now:number){
  return {id,minutes:new Minutes(),history:[] as Bar[],detector:newDetector(id,profile),sightings:new TrendSightings(),processedThrough:0,
    start:now,dirty:false,retry:0,failed:false,restoredThrough:0,loaded:false,liquid:false,trend:undefined as TrendLeg|undefined};
}
type Stream=ReturnType<typeof stream>;

export class FormationService {
  private streams=new Map<string,Stream>();
  private instruments=new Map<string,{value:number|null;at:number}>();
  private queue=new Set<Stream>();
  private working?:Promise<void>;
  private loading=false;
  constructor(source:NativeChartSource,local:()=>boolean=()=>false){
    this.source=source;this.local=local;
  }
  private source:NativeChartSource;
  private local:()=>boolean;

  catalogue(items:Pick<Instrument,'id'|'turnover24h'>[],at:number){
    for(const i of items){
      const value=i.turnover24h==null?null:Number(i.turnover24h);
      this.instruments.set(i.id,{value,at});
      const s=this.streams.get(i.id);
      if(s?.trend&&s.processedThrough===Math.floor(at/minute)*minute&&!s.dirty&&!this.queue.has(s))
        s.sightings.observe(s.trend,s.processedThrough,s.detector.series.turnover15,value);
    }
    for(const [id,q] of this.instruments)if(at-q.at>900000)this.instruments.delete(id);
  }
  start(id:string,at:number){
    this.drop(id);
    this.streams.set(id,stream(id,at));
  }
  drop(id:string){
    const s=this.streams.get(id);
    if(s)this.queue.delete(s);
    this.streams.delete(id);
  }
  observe(t:Trade){
    const id=t.instrumentId;
    let s=this.streams.get(id);
    if(!s){s=stream(id,t.eventAt);this.streams.set(id,s);}
    const closed=s.minutes.observe(t);
    if(!closed)return;
    if(closed==='gap'||closed.openAt<s.start){
      // A stream beginning mid-minute or a late correction cannot supply a complete bar.
      if(closed==='gap'&&t.eventAt<s.minutes.current!.openAt){
        const from=Math.floor(t.eventAt/minute)*minute;
        this.source.invalidate?.(id,from,from+minute,'1m');
      }
      this.drop(id);
      const next=stream(id,t.eventAt);
      next.minutes=s.minutes;
      next.start=closed==='gap'?next.minutes.current!.openAt+minute:next.minutes.current!.openAt;
      next.retry=s.retry;
      this.streams.set(id,next);
      return;
    }
    s.history.push(closed);
    if(s.history.length>depth)s.history.shift();
    this.enqueue(s);
  }

  private enqueue(s:Stream){
    this.queue.add(s);
    this.working??=this.process();
  }
  private async process(){
    while(this.queue.size){
      await new Promise<void>(resolve=>setImmediate(resolve));
      const s=this.queue.values().next().value;
      if(!s)continue;
      this.queue.delete(s);
      try{
        const rows=s.detector.series.rows;
        if(s.dirty||rows.length>1080){
          s.detector=newDetector(s.id,profile);
          s.dirty=false;
        }
        const last=s.detector.series.rows.at(-1)?.at??-1;
        // Yield regularly during backfills so other market events can still run.
        const deadline=performance.now()+3;
        for(const [index,bar] of s.history.entries()){
          if(bar.openAt<=last)continue;
          advanceDetector(s.detector,bar);
          const at=bar.openAt+minute;
          if(at>s.processedThrough&&at>=s.restoredThrough){
            const series=s.detector.series;
            s.processedThrough=at;
            s.liquid=liquidMinutes(s.history.slice(Math.max(0,index-29),index+1));
            s.trend=s.liquid&&series.rows.length>=44?detectTrend(series.rows.slice(-depth)):undefined;
            if(s.trend){
              const q=this.instruments.get(s.id);
              s.sightings.observe(s.trend,at,series.turnover15,q&&q.at<at+minute&&at-q.at<900000?q.value:null);
            }
          }
          if(performance.now()>=deadline&&bar!==s.history.at(-1)){
            this.queue.add(s);
            break;
          }
        }
      }catch{
        s.failed=true;s.dirty=true;s.loaded=false;
      }
    }
    this.working=undefined;
  }
  async drain(){await this.working;}

  // At most one background history read, independently of the number of open browsers.
  async tick(now:number){
    if(this.loading||this.local())return;
    const streams=[...this.streams.values()];
    const due=(x:Stream)=>!x.loaded&&now>=x.retry&&
      x.minutes.current?.openAt===Math.floor(now/minute)*minute&&x.minutes.current.openAt>=x.start&&now-x.minutes.current.openAt>=3000;
    const s=streams.find(x=>!x.retry&&due(x))??streams.find(due);
    if(!s)return;
    const before=s.minutes.current!.openAt;
    this.loading=true;
    try{
      const data=await this.source(s.id,before,depth,'1m',AbortSignal.timeout(20000),{background:true});
      if(this.streams.get(s.id)!==s)return;
      const combined=new Map(s.history.map(b=>[b.openAt,b]));
      for(const b of data)if(b.final&&b.quality!=='partial'&&b.openAt<before)combined.set(b.openAt,b);
      const tail:Bar[]=[];
      for(let t=s.minutes.current!.openAt-minute;tail.length<depth;t-=minute){
        const bar=combined.get(t);
        if(!bar)break;
        tail.push(bar);
      }
      if(!tail.length)throw Error('Missing latest closed minute');
      s.loaded=tail.length===depth;
      s.retry=s.loaded?0:now+120000;
      s.failed=false;
      // Short histories may be listings or temporary gaps. Keep live sightings on retries.
      if(s.restoredThrough&&tail.length<=s.history.length)return;
      if(!s.restoredThrough)s.sightings=new TrendSightings();
      s.history=tail.reverse();
      s.restoredThrough=before;s.dirty=true;
      s.processedThrough=before-minute;
      this.enqueue(s);
      await this.drain();
      if(this.streams.get(s.id)===s&&s.trend&&!this.local()){
        // A missing preceding day must not hide an otherwise valid live signal.
        await s.sightings.restore(s.history.slice(),(end,count)=>
          this.source(s.id,end,count,'1m',AbortSignal.timeout(20000),{background:true})).catch(()=>{});
      }
    }catch{
      s.failed=true;s.retry=now+120000;
    }finally{this.loading=false;}
  }
  closedMinutes(id:string):readonly Bar[]|undefined{
    return this.streams.get(id)?.history;
  }
  bars(id:string){
    const s=this.streams.get(id);
    return s?.minutes.current?[...s.history,s.minutes.current]:undefined;
  }
  list(now:number,filters=trendDefaults,lines?:LineFilters):FormationList{
    const counts=()=>({total:0,ready:0,stale:0,failed:0,illiquid:0});
    const coverage={binance:counts(),bybit:counts()};
    const items:Formation[]=[];
    const trends:Trend[]=[];
    for(const [id,s] of this.streams){
      const c=coverage[id.split(':')[0] as Exchange];
      c.total++;
      const live=s.minutes.current!,state=s.detector,series=state.series,rows=series.rows;
      if(s.failed)c.failed++;
      if(!live){if(now-s.start>90000)c.stale++;continue;}
      if(now-live.lastTradeAt!>90000||now-live.openAt>=minute+5000){c.stale++;continue;}
      if(this.queue.has(s)||s.dirty||rows.length<44||rows.at(-1)!.at!==live.openAt-minute)continue;
      c.ready++;
      if(!s.liquid){c.illiquid++;continue;}
      const q=this.instruments.get(id);
      const turnover24h=q&&now-q.at<900000?q.value:null;
      if(s.trend)trends.push({...s.trend,...s.sightings.first(filters),instrument:id,id:[id,'trend',s.trend.direction,s.trend.startAt].join('/'),
        asOf:live.openAt,turnover24h,turnover15:series.turnover15});
      const best=new Map<string,Formation>();
      for(const track of state.tracks){
        if(rows.length-1-track.line.a.i<profile.minAge)continue;
        const {line}=track,{a,b}=line;
        const price=+live.close,linePrice=priceAt(line,rows.length);
        const distance=Math.abs(price-linePrice)*100/price;
        if(distance>profile.maxPercent)continue;
        const shape=collectContacts(rows,line,profile);
        if(!shape)continue;
        const stage=shape.contacts.length>=3?'formed':'approach';
        const prev=rows.at(-1)!;
        if(stage==='approach'){
          const gap=Math.abs(price-linePrice),previousGap=Math.abs(prev.close-priceAt(line,rows.length-1));
          if(!shape.ready||gap>1.5*prev.atr||(!shape.pending&&!track.sent&&gap>=previousGap))continue;
        }
        const firstSeen=track.firstSeen??live.openAt;
        const {score,points,compression}=quality(line,shape,rows.length-1,rows.at(-1)!.atr,profile);
        const item:Formation={id:[id,line.side,a.at,b.at].join('/'),instrument:id,stage,line,
          contacts:shape.contacts,asOf:live.openAt,firstSeen,updatedAt:live.lastTradeAt!,
          age:rows.length-1-a.i,score:stage==='formed'?score:null,points:stage==='formed'?points:{},
          distance,price,linePrice,waves:shape.waves,compression,version:profile.version,
          crossing:direction(line)*(price-linePrice)<0,restored:track.sent===stage&&track.stageAt!<=s.restoredThrough,
          turnover24h,turnover15:series.turnover15};
        if(lines&&!passesLineFilters(item,lines))continue;
        const key=stage+line.side,prior=best.get(key);
        if(!prior||(item.score??0)>(prior.score??0)||item.score===prior.score&&distance<prior.distance)best.set(key,item);
      }
      items.push(...best.values());
    }
    return {asOf:now,enabled:true,localOnly:this.local(),coverage,items,trends};
  }
}

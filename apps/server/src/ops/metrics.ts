import {monitorEventLoopDelay} from 'node:perf_hooks';
import type {Exchange} from '../../../../packages/contracts/src/market.ts';

function summary(values:number[]) {
  const sorted=[...values].sort((a,b)=>a-b);
  const value=(p:number)=>sorted.length?Math.round(1000*sorted[Math.max(0,Math.ceil(p*sorted.length)-1)])/1000:null;
  return {samples:sorted.length,p50:value(.5),p95:value(.95),p99:value(.99)};
}
export class MarketMetrics {
  private losses={
    binance:{badFrames:0,dropped:0,droppedPanels:{oi:0,liq:0},dedupOverflows:0},
    bybit:{badFrames:0,dropped:0,droppedPanels:{oi:0,liq:0},dedupOverflows:0},
  };
  badFrame(exchange:Exchange) {this.losses[exchange].badFrames++;}
  dedupOverflow(exchange:Exchange) {this.losses[exchange].dedupOverflows++;}
  drop(exchange:Exchange,count:number) {this.losses[exchange].dropped+=count;}
  dropPanel(exchange:Exchange,kind:'oi'|'liq') {this.losses[exchange].droppedPanels[kind]++;}
  private delays:Record<Exchange,{market:number[];processing:number[];cursor:number;signals:number;queue:number;peak:number;age:number}>={
    binance:{market:[],processing:[],cursor:0,signals:0,queue:0,peak:0,age:0},
    bybit:{market:[],processing:[],cursor:0,signals:0,queue:0,peak:0,age:0},
  };
  // Sample at most one completed trade per venue per 100 ms. Keep trade
  // timing separate from actual signals, including in quiet markets.
  private tradeDelay?:Record<Exchange,{next:number;market:number[];processing:number[];count:number}>;
  sampleTrades(enabled:boolean){
    const empty=()=>({next:0,market:[],processing:[],count:0});
    this.tradeDelay=enabled?{binance:empty(),bybit:empty()}:undefined;
  }
  get samplingTrades(){return !!this.tradeDelay;}
  trade(exchange:Exchange,marketDelay:number,receivedMono:number){
    const d=this.tradeDelay?.[exchange];
    if(!d||receivedMono<d.next)return;
    d.next=receivedMono+100;
    const i=d.count++%4096;
    d.market[i]=marketDelay;
    d.processing[i]=performance.now()-receivedMono;
  }
  private eventLoop=monitorEventLoopDelay({resolution:20});
  private started=false;
  enable(){
    if(!this.started) {this.eventLoop.enable();this.started=true;}
  }
  close() {
    if(this.started) this.eventLoop.disable();
    this.started=false;
  }
  signal(exchange:Exchange,marketDelay:number,processing:number) {
    const d=this.delays[exchange];
    const i=d.cursor++%4096;
    d.market[i]=marketDelay;
    d.processing[i]=processing;
    d.signals++;
  }
  private queues={binance:new Map<object,{depth:number;since:number}>(),bybit:new Map<object,{depth:number;since:number}>()};
  queue(exchange:Exchange,depth:number,age:number,group:object=this) {
    const d=this.delays[exchange],groups=this.queues[exchange];
    const previous=groups.get(group);
    d.queue+=depth-(previous?.depth??0);
    if(!depth)groups.delete(group);
    else{
      const since=Date.now()-Math.max(0,age);
      if(previous){previous.depth=depth;previous.since=since;}
      else groups.set(group,{depth,since});
    }
    d.peak=Math.max(d.queue,d.peak);
  }
  snapshot() {
    const exchange=(key:Exchange)=>{
      const d=this.delays[key];
      const loss=this.losses[key],trades=this.tradeDelay?.[key];
      const now=Date.now();
      d.age=Math.max(0,...Array.from(this.queues[key].values(),q=>now-q.since));
      return {signals:d.signals,exchangeToServerMs:summary(d.market),serverProcessingMs:summary(d.processing),
        tradeSample:trades?{count:trades.count,exchangeToServerMs:summary(trades.market),serverProcessingMs:summary(trades.processing)}:undefined,
        badFrames:loss.badFrames,dedupOverflows:loss.dedupOverflows,droppedPanels:{...loss.droppedPanels},
        queue:{depth:d.queue,peak:d.peak,ageMs:d.age,dropped:loss.dropped}};
    };
    return {uptimeSec:Math.floor(process.uptime()),rssBytes:process.memoryUsage().rss,
      eventLoopP95Ms:this.started?this.eventLoop.percentile(95)/1e6:null,
      binance:exchange('binance'),bybit:exchange('bybit')};
  }
}

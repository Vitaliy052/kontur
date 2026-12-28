import {bucket} from '../../../../packages/contracts/src/market.ts';
import type {Bar,Exchange,SourceState,Trade} from '../../../../packages/contracts/src/market.ts';
import type {RuleId,Settings,SettingsVersion} from '../../../../packages/contracts/src/settings.ts';
import type {Candidate,Chart,ChartLayers,ChartMode,Evidence,LiqPoint,OiPoint,Signal} from '../../../../packages/contracts/src/wire.ts';
import {CandleSeries} from './candles.ts';
import {volumeBaseline,volumeEvidence} from '../rules/volume.ts';
import type {Store} from '../storage/store.ts';
import {RuleState} from './rule-state.ts';
import type {MarketObservation} from '../exchanges/adapter.ts';
import {createPump,trackPump} from '../rules/pump.ts';
import type {PumpEpisode} from '../rules/pump.ts';
import {MarketMetrics} from '../ops/metrics.ts';
import type {Trace} from '../replay/session.ts';
import {loadChartPage,loadNativeChartPage} from './chart-history.ts';
import type {ArchiveSource,NativeChartSource} from './chart-history.ts';
import {frameBucket,frameMs} from '../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../packages/contracts/src/time.ts';

import type {PriceAlertService} from '../price-alerts/service.ts';
import {preferChartBar} from '../../../../packages/contracts/src/chart-bars.ts';
import {ruleSchema} from '../../../../packages/contracts/src/settings.ts';
import {BtcGuard} from './btc-guard.ts';

type InstrumentState = {
  candles:CandleSeries; episode:number|null; baseline:ReturnType<typeof volumeBaseline>; baselineAt:number;
  rules:RuleState; scanning:boolean; pumpBlocked:boolean; guardPumpBlocked:boolean;
};
type Output = {
  publishBar(id:string,bar:Bar):void;
  invalidateChart?(id:string):void;
  publishSignal(signal:Signal):void;
  publishStatus(exchange:Exchange,status:SourceState):void;
  publishPanels?(id:string,points:{oi?:OiPoint;liq?:LiqPoint}):void;
  publishPump?(id:string):void;
};
export class Engine {
  readonly sources:Partial<Record<Exchange,SourceState>>={};
  readonly lastStreamAt:Partial<Record<Exchange,number>>={};
  readonly store:Store;
  readonly metrics=new MarketMetrics();
  priceAlerts?:PriceAlertService;
  settings:SettingsVersion;
  workspaceRevision=0;
  private states=new Map<string,InstrumentState>();
  private barOutput=new Map<string,{at:number;bar:Bar;timer:NodeJS.Timeout}>();
  private output:Output;
  private operations:Promise<unknown>=Promise.resolve();
  private instruments=new Map<string,Promise<void>>();
  private publication=Promise.resolve();
  private catchingUp?:Promise<void>;
  private awaitingSequence=new Map<number,Signal>();
  private settingsWrites=Promise.resolve();
  private barWrites=new Set<Promise<void>>();
  private pendingAlerts=0;
  private earlyAlerts=new WeakSet<Trade>();
  private pumps=new Map<string,PumpEpisode>();
  private pumpCool=new Map<string,number>();
  private persistedPumpAt=new Map<string,number>();
  private pendingOi=new Map<string,OiPoint>();
  private pendingLiq=new Map<string,LiqPoint>();
  private published=0;
  private btcGuard:BtcGuard;
  trace?:Trace;
  density?:import('./density/service.ts').DensityService;
  formations?:import('./formations/service.ts').FormationService;
  invalidateHistory?:(id:string,frame?:ChartFrame)=>void;
  constructor(store:Store,settings:SettingsVersion,output:Output) {
    this.store=store;
    this.settings=settings;
    this.output=output;
    this.btcGuard=new BtcGuard(settings.value.btcGuard);
  }
  btcGuardStatus() {return this.btcGuard.status(Date.now(),this.sources);}
  status(exchange:Exchange,status:SourceState) {
    this.sources[exchange]=status;
    this.output.publishStatus(exchange,status);
  }
  async recover() {
    this.metrics.enable();
    this.published=await this.store.feedCursor();
    for(const entry of await this.store.openPumps()) this.pumps.set(entry.instrumentId,{...entry,coverageGap:true});
  }
  seed(id:string,history:Bar[],observedAt:number,oi:OiPoint[]=[],active:RuleId[]=[]) {
    this.invalidateHistory?.(id,'3m');
    const candles=new CandleSeries(history,observedAt,()=>this.metrics.dedupOverflow(id.split(':')[0] as Exchange));
    this.states.set(id,{candles,episode:null,baseline:null,baselineAt:-1,rules:new RuleState(observedAt,oi,active),scanning:true,pumpBlocked:false,guardPumpBlocked:false});
  }
  async seedLive(id:string,history:Bar[],observedAt:number,oi:OiPoint[]=[]) {
    const [active,panels]=await Promise.all([this.store.activeRules(id),this.store.loadPanels(id,observedAt-7*3600_000,observedAt)]);
    const ordered=[...new Map([...oi,...panels.oi].map(p=>[p.time,p])).values()].sort((a,b)=>a.time-b.time);
    this.seed(id,history,observedAt,ordered,active);
    this.states.get(id)?.rules.restoreMinutes([...panels.liq,...[...this.pendingLiq].filter(([key])=>key.startsWith(id+'|')).map(([,point])=>point)]);
  }
  announceSeed(id:string,observedAt:number) {
    this.formations?.start(id,observedAt);
    const state=this.states.get(id);
    if(state && state.rules.observedAt<observedAt) {
      state.candles.interrupt(observedAt);
      state.rules.observedAt=observedAt;
    }
    if(state&&this.trace) this.trace.write({kind:'seed',at:Date.now(),id,observedAt,
      bars:state.candles.chart(500),oi:state.rules.panels(observedAt-7*3600_000,observedAt).oi,scanning:state.scanning});
    this.output.invalidateChart?.(id);
  }
  mergeOiHistory(id:string,points:OiPoint[]) {
    return this.forInstrument(id,async ()=>{
      this.states.get(id)?.rules.oi.merge(points);
      this.trace?.write({kind:'oi-history',at:Date.now(),id,oi:points});
    });
  }
  setScanning(id:string,scanning:boolean) {
    const state=this.states.get(id);
    if(state) state.scanning=scanning;
  }
  readiness(exchange:Exchange) {
    const counts:Partial<Record<RuleId,number>>={};
    const rules=ruleSchema.options.filter(rule=>rule!=='volume'&&
      this.settings.value[rule]?.enabled) as Exclude<RuleId,'volume'>[];
    if(this.settings.value.volume.enabled) counts.volume=0;
    for(const rule of rules) counts[rule]=0;
    for(const [id,state] of this.states) if(id.startsWith(exchange+':')&&state.scanning) {
      if(counts.volume!==undefined&&state.candles.current&&state.candles.current.quality!=='partial'&&state.baseline) counts.volume++;
      for(const rule of rules) if(state.rules.ready(rule,this.settings.value)) counts[rule]=(counts[rule]??0)+1;
    }
    return counts;
  }
  repairRange(id:string) {
    const candles=this.states.get(id)?.candles;
    if(!candles?.current) return null;
    const partial=candles.before(candles.current.openAt,Math.max(20,this.settings.value.volume.bars)).filter(bar=>bar.quality==='partial');
    return partial.length?{before:partial.at(-1)!.openAt+180000,first:partial[0].openAt}:null;
  }
  private writeBars(id:string,bars:Bar[],retry:boolean) {
    const work=this.store.saveBars(id,bars,retry).finally(()=>this.barWrites.delete(work));
    this.barWrites.add(work);
    return work;
  }
  async drainWrites() {
    await this.settingsWrites;
    await this.pendingOperations();
    await Promise.allSettled([this.publication,...this.barWrites,this.priceAlerts?.drain().catch(error=>{
      console.error('Не удалось завершить запись ценовых пересечений',error);
    })]);
  }
  restoreBars(id:string,bars:Bar[],observedAt=Date.now()) {
    return this.forInstrument(id,async ()=>{
      this.invalidateHistory?.(id,'3m');
      const state=this.states.get(id);
      if(!state) return;
      const restored=state.candles.mergeHistory(bars);
      const saved=this.writeBars(id,restored,false);
      this.trace?.write({kind:'repair',at:observedAt,id,bars});
      state.baselineAt=-1;
      for(const bar of restored) this.output.publishBar(id,bar);
      // The repair caller still awaits persistence, outside the trade queue.
      return {saved};
    }).then(result=>result?.saved);
  }
  drop(id:string) {
    if(id.startsWith('binance:'))this.density?.reset(id);
    this.formations?.drop(id);
    this.invalidateHistory?.(id);
    const [exchange,,symbol]=id.split(':');
    if(symbol==='BTCUSDT'&&(exchange==='binance'||exchange==='bybit')) this.btcGuard.reset(exchange);
    this.priceAlerts?.reset([id]);
    this.states.delete(id);
    const pending=this.barOutput.get(id);
    if(pending) clearTimeout(pending.timer);
    this.barOutput.delete(id);
  }
  reset(exchange:Exchange,at:number,ids?:string[],priceIds=ids) {
    if(!ids||ids.includes(exchange+':usdt-perp:BTCUSDT')) this.btcGuard.reset(exchange,at);
    if(!priceIds||priceIds.length)this.priceAlerts?.reset(priceIds??exchange);
    this.trace?.write({kind:'gap',at,exchange,ids});
    const affected=ids?new Set(ids):undefined;
    for(const [id,state] of this.states) if(id.startsWith(exchange+':')&&(!affected||affected.has(id))) {
      if(exchange==='binance')this.density?.reset(id);
      this.formations?.start(id,at);
      this.invalidateHistory?.(id,'3m');
      const partial=state.candles.interrupt(at);
      if(partial) this.publish(id,partial);
      state.baselineAt=-1;
      const panels=state.rules.panels(at-7*3600_000,at);
      state.rules=new RuleState(at,panels.oi,[...state.rules.active]);
      state.rules.restoreMinutes(panels.liq);
      const pump=this.pumps.get(id);
      if(pump) this.pumps.set(id,{...pump,coverageGap:true});
    }
  }
  resetLiquidations(exchange:Exchange,at:number,ids:string[]) {
    const reset=(id:string)=>this.states.get(id)?.rules.resetLiquidations(at);
    const affected=ids.filter(id=>id.startsWith(exchange+':'));
    if(this.trace)return this.serial(async()=>{
      this.trace?.write({kind:'gap',at,exchange,ids,scope:'liq'});
      affected.forEach(reset);
    });
    return Promise.all(affected.map(id=>this.forInstrument(id,async()=>reset(id)))).then(()=>{});
  }
  clearOutput() {
    this.metrics.close();
    for(const {timer} of this.barOutput.values()) clearTimeout(timer);
    this.barOutput.clear();
  }
  async bootstrap() {
    const [recent,workspace]=await Promise.all([this.store.screenerSignals(),this.store.workspace()]);
    return {...recent,workspace,settings:this.settings,sources:this.sources};
  }
  async chart(id:string,before?:number,limit=this.settings.value.chartDepth,archive?:{
    days:number;load?:ArchiveSource;native?:NativeChartSource;frame?:ChartFrame;at?:number;panels?:boolean;signal?:AbortSignal;mode?:ChartMode;
  }):Promise<Chart> {
    const frame=archive?.frame??'3m';
    const now=Math.min(Date.now(),archive?.at??Infinity);
    const cutoff=archive?.at!==undefined?frameBucket(now,frame):undefined;
    before=cutoff===undefined?before:Math.min(before??Infinity,cutoff);
    const until=before??Number.MAX_SAFE_INTEGER;
    const [saved,instrument]=await Promise.all([frame==='3m'?this.store.bars(id,until,limit):[],this.store.chartInstrument(id)]);
    const state=this.states.get(id);
    const live=frame==='3m'?state?.candles.chart(limit,until)??[]:[];
    const byTime=new Map(saved.map(bar=>[bar.openAt,bar]));
    for(const bar of live) {
      byTime.set(bar.openAt,preferChartBar(byTime.get(bar.openAt),bar));
    }
    const eligible=instrument?.status==='trading';
    const local=archive?.mode==='local';
    const pageSource=archive&&(local||eligible&&(archive.native||frame==='3m'&&archive.load))?
      async(end:number,count:number)=>{
        archive.signal?.throwIfAborted();
        if(local)return archive.native?.peek?.(id,end,count,frame)??[];
        if(!archive.native)return archive.load!(id,end,count,archive.signal);
        return archive.native(id,end,count,frame,archive.signal,{
          fixed:archive.at!==undefined||before!==undefined,background:archive.mode==='mini',
        });
      }:undefined;
    const page=archive?(frame==='3m'
      ?await loadChartPage([...byTime.values()],{now,before,limit:Math.min(limit,500),days:archive.days,page:pageSource})
      :await loadNativeChartPage({now,before,limit,days:archive.days,frame,page:pageSource})):undefined;
    const bars=page?.bars??[...byTime.values()].sort((a,b)=>a.openAt-b.openAt).slice(-limit);
    archive?.signal?.throwIfAborted();
    if(page&&archive?.native?.asOf&&before===undefined) {
      page.history.asOf=archive.native.asOf(id,frameBucket(now,frame)+frameMs(frame),Math.min(3,limit),frame);
    }
    const price={instrumentId:id,bars,tickSize:instrument?.tickSize,history:page?.history,
      status:state?(state.scanning?'Наблюдение':'Вне отбора'):'История'};
    if(archive?.mode)return {...price,deferred:true,signals:[],oi:[],liq:[]};
    return {...price,...await this.chartLayers(id,frame,bars[0]?.openAt??until,until,archive?.panels!==false)};
  }
  async chartLayers(id:string,frame:ChartFrame,from:number,until:number,wantPanels:boolean):Promise<ChartLayers>{
    const state=this.states.get(id);
    const livePanels=wantPanels?state?.rules.panels(from,until):undefined;
    const panelsTask=wantPanels?this.store.loadChartPanels(id,from,until,frameMs(frame),
      livePanels??{oi:[],liq:[]},frame!=='3m'):{oi:[],liq:[]};
    const [signals,panels,gaps]=await Promise.all([this.store.markers(id,from,until),
      panelsTask,wantPanels?this.store.gaps(id,from,until):[]]);
    const merged=<T extends {time:number}>(a:T[],b:T[]=[])=>[...new Map([...a,...b].map(p=>[p.time,p])).values()].sort((a,b)=>a.time-b.time);
    return {instrumentId:id,signals,oi:panels.oi,liq:frame==='3m'?merged(panels.liq,livePanels?.liq):panels.liq,gaps};
  }
  private pendingOperations(){
    return this.instruments.size?Promise.all([this.operations,...this.instruments.values()]):this.operations;
  }
  private serial<T>(action:()=>Promise<T>) {
    const result=this.pendingOperations().then(action);
    this.instruments.clear();
    this.operations=result.catch(()=>{});
    return result;
  }
  private forInstrument<T>(id:string,action:()=>Promise<T>,guard=false){
    if(this.trace)return this.serial(action);
    const prefix=id.slice(0,id.indexOf(':')+1);
    const barrier=prefix+'guard';
    const key=guard?barrier:id;
    // BTC pauses affect only this venue. Earlier work on the same venue must
    // finish before the pause, while the other exchange keeps processing.
    let before=this.instruments.get(id)??this.instruments.get(barrier)??this.operations;
    if(guard){
      const dependencies=[this.operations];
      for(const [name,work] of this.instruments)if(name.startsWith(prefix)){
        dependencies.push(work);
        this.instruments.delete(name);
      }
      before=Promise.all(dependencies);
    }
    const result=before.then(action);
    const release=()=>{if(this.instruments.get(key)===tail)this.instruments.delete(key);};
    const tail=result.then(release,release);
    this.instruments.set(key,tail);
    return result;
  }
  trade(trade:Trade) {return this.observe(trade);}
  observe(input:MarketObservation,deadline?:number) {
    const run=()=>{
      if(deadline!==undefined && Date.now()>deadline) return Promise.resolve(false as const);
      if(this.trace) {
        const {receivedMono:_receivedMono,...event}=input;
        this.trace.write({kind:'input',at:Date.now(),event});
      }
      return this.process(input).then(()=>{
        if(input.kind==='trade'&&input.receivedMono!==undefined&&this.metrics.samplingTrades)
          this.metrics.trade(input.instrumentId.startsWith('binance:')?'binance':'bybit',input.receivedAt-input.eventAt,input.receivedMono);
        return true;
      });
    };
    return this.forInstrument(input.instrumentId,run,input.kind==='trade'&&input.instrumentId.endsWith(':BTCUSDT'));
  }
  saveSettings(expectedVersion:number,value:Settings) {
    // At most one connection can wait for a settings change per engine.
    const save=this.settingsWrites.then(()=>{
      if(expectedVersion!==this.settings.version)return null;
      return this.store.withSettingsWrite(expectedVersion,value,commit=>this.serial(async()=>{
        const rules=(['price_fast','price_slow','drop_fast','drop_slow','oi','liq'] as const)
          .filter(rule=>JSON.stringify(this.settings.value[rule])!==JSON.stringify(value[rule]));
        const baselines=[];
        if(rules.length)for(const [id,state] of this.states)for(const rule of rules){
          const evidence=state.rules.baseline(rule,value);
          if(evidence!==undefined)baselines.push({id,rule,active:!!evidence});
        }
        const change=await commit(Date.now(),baselines);
        this.changeSettings(change);
        for(const {id,rule,active} of baselines) {
          const state=this.states.get(id);
          if(active) state?.rules.active.add(rule);
          else state?.rules.active.delete(rule);
        }
        this.trace?.write({kind:'profile',at:Date.now(),settings:change});
        return change;
      }));
    });
    this.settingsWrites=save.then(()=>{},()=>{});
    return save;
  }
  private bufferPanel<T extends OiPoint|LiqPoint>(map:Map<string,T>,kind:'oi'|'liq',id:string,point:T) {
    const key=id+'|'+point.time;
    if(map.size>=20_000 && !map.has(key)) {
      const oldest=map.keys().next().value!;
      map.delete(oldest);
      this.metrics.dropPanel(oldest.split(':')[0] as Exchange,kind);
    }
    map.set(key,point);
  }
  private checkPrice(input:Trade){
    this.pendingAlerts++;
    return this.priceAlerts!.observe(input)
      .catch(error=>console.error('Ошибка обработки ценового алерта',input.instrumentId,error))
      .finally(()=>{this.pendingAlerts--;});
  }
  priceChecked(input:Trade){return this.earlyAlerts.has(input);}
  observePriceEarly(input:Trade){
    // Price levels need only consecutive trades, even during REST warmup
    // or a blocked candle calculation.
    if(!this.priceAlerts?.watches(input.instrumentId)||this.pendingAlerts>=8192)return false;
    this.earlyAlerts.add(input);
    void this.checkPrice(input);
    return true;
  }
  private async process(input:MarketObservation) {
    if(input.kind==='trade'||input.kind==='mark') {
      const exchange=input.instrumentId.split(':')[0] as Exchange;
      this.lastStreamAt[exchange]=Math.max(this.lastStreamAt[exchange]??0,Math.min(input.receivedAt,input.eventAt));
    }
    if(input.kind==='trade') {
      this.btcGuard.observe(input);
      if(this.priceAlerts?.watches(input.instrumentId)&&!this.earlyAlerts.delete(input)) {
        const work=this.checkPrice(input);
        if(this.pendingAlerts>=8192)await work;
      }
    }
    const state=this.states.get(input.instrumentId);
    if(!state) return;
    if(input.kind==='trade') {
      if(!await this.volume(input,state)) return;
    } else if(input.eventAt<state.rules.lastMarketAt-5000 && input.kind!=='oi') return;
    const rules=state.rules;
    const settings=this.settings.value;
    if(input.kind==='liquidation'&&rules.active.has('liq')&&rules.liquidationDecision(input.eventAt,settings)===null) {
      await this.transition(input,state,'liq',null);
    }
    rules.consume(input,settings);
    if(rules.lastOi) {
      this.bufferPanel(this.pendingOi,'oi',input.instrumentId,rules.lastOi);
      this.output.publishPanels?.(input.instrumentId,{oi:rules.lastOi});
    }
    if(rules.lastLiq) {
      this.bufferPanel(this.pendingLiq,'liq',input.instrumentId,rules.lastLiq);
      this.output.publishPanels?.(input.instrumentId,{liq:rules.lastLiq});
    }
    if(state.scanning) {
      for(const decision of rules.decisions(input,settings)) {
        await this.transition(input,state,decision.rule,decision.evidence);
      }
    }
    if(state.scanning||this.pumps.has(input.instrumentId)) await this.pump(input,state);
  }
  private async volume(trade:Trade&{receivedMono?:number},state:InstrumentState) {
    const late=state.candles.isLate(trade);
    const bars=state.candles.apply(trade);
    if(!bars.length) return false;
    this.formations?.observe(trade);
    this.density?.observe(trade);
    for(const bar of bars) this.publish(trade.instrumentId,bar);
    const closed=bars.filter(bar=>bar.final);
    if(closed.length) {
      const work=this.writeBars(trade.instrumentId,closed,true);
      if(this.barWrites.size>=2048) await work;
      else void work.catch(error=>console.error('Ошибка записи закрытых свечей',trade.instrumentId,error));
      // Late trades can correct the preceding baseline without rolling this candle.
      state.baselineAt=-1;
    }
    const current=state.candles.current;
    if(!current || current.openAt!==bucket(trade.eventAt)) return false;
    if(current.quality==='partial'||!state.scanning) return !late;
    const config=this.settings.value.volume;
    if(state.baselineAt!==current.openAt) {
      state.baseline=volumeBaseline(current.openAt,state.candles.before(current.openAt,config.bars),config);
      state.baselineAt=current.openAt;
    }
    const evidence=volumeEvidence(current,state.baseline,config);
    if(late) {
      if(evidence) state.episode=current.openAt;
      return false;
    }
    if(!evidence||state.episode===current.openAt) return true;
    const candidate:Candidate={instrumentId:trade.instrumentId,ruleId:'volume',episodeKey:String(current.openAt),
      marketAt:trade.eventAt,receivedAt:trade.receivedAt,settingsVersion:this.settings.version,evidence};
    await this.commit(candidate,state,config.cooldownSec,trade.receivedMono);
    state.episode=current.openAt;
    return true;
  }
  private async commit(candidate:Candidate,state:InstrumentState,cooldown:number,receivedMono?:number,pump?:{p0:string;price:string;config:Settings['pump']}) {
    if(this.btcGuard.blocked(candidate.instrumentId,candidate.receivedAt)) {
      this.btcGuard.suppress(candidate.instrumentId);
      return null;
    }
    const bars=state.candles.chart(this.settings.value.chartDepth);
    const signal=await this.store.commit(candidate,bars,cooldown,state.rules.panels(bars[0]?.openAt??candidate.marketAt,candidate.marketAt+1),pump);
    if(signal) {
      // The store returns the committed payload. In live mode a contiguous
      // event can be sent immediately, even while maintenance reads an older page.
      try {
        if(receivedMono===undefined||this.trace)await this.publishCommitted();
        else if(signal.seq===this.published+1)this.deliver(signal);
        else if(signal.seq>this.published){
          // A delayed COMMIT reply can arrive before the fallback feed read.
          // Keep a small window of confirmed payloads, with SQL as the fallback.
          if(signal.seq-this.published<=64)this.awaitingSequence.set(signal.seq,signal);
          if(!this.catchingUp){
            this.catchingUp=this.publishCommitted()
              .catch(error=>console.error('Повтор публикации сохранённых сигналов',error))
              .finally(()=>{this.catchingUp=undefined;});
          }
        }
      }
      catch(error){console.error('Повтор публикации сохранённых сигналов',error);}
      if(receivedMono!==undefined) this.metrics.signal(candidate.instrumentId.split(':')[0] as Exchange,
        candidate.receivedAt-candidate.marketAt,performance.now()-receivedMono);
    }
    return signal;
  }
  private publishCommitted() {
    const result=this.publication.then(()=>this.publishBatch());
    this.publication=result.catch(()=>{});
    return result;
  }
  private async publishBatch() {
    const events=await this.store.feed(this.published,1000);
    for(const event of events)this.deliver(event);
  }
  private deliver(event:Signal) {
    if(event.seq<=this.published)return;
    // A feed page may jump past records removed by retention.
    if(event.seq>this.published+1){
      for(const seq of this.awaitingSequence.keys())if(seq<event.seq)this.awaitingSequence.delete(seq);
    }
    let next:Signal|undefined=event;
    while(next){
      this.output.publishSignal(next);
      this.published=next.seq;
      this.awaitingSequence.delete(next.seq);
      next=this.awaitingSequence.get(this.published+1);
    }
  }
  private async transition(input:MarketObservation,state:InstrumentState,rule:RuleId,evidence:Evidence|null|undefined) {
    if(evidence===undefined) return;
    const rules=state.rules;
    const active=rules.active.has(rule);
    if(!evidence) {
      if(active) {
        await this.store.setActive(input.instrumentId,rule,false);
        rules.active.delete(rule);
      }
      return;
    }
    if(active) return;
    const {eventAt:marketAt,receivedAt,instrumentId}=input;
    const episodeKey=marketAt+':'+(input.kind==='trade'?input.tradeId:input.kind);
    const candidate:Candidate={instrumentId,marketAt,receivedAt,episodeKey,ruleId:rule,settingsVersion:this.settings.version,evidence:
      rule==='liq'?{...evidence,coverage:instrumentId.startsWith('binance:')?'largest-snapshot-per-second':'public-all-liquidations'}:evidence};
    const signal=await this.commit(candidate,state,this.settings.value[rule].cooldownSec,input.receivedMono);
    if(!signal) await this.store.setActive(instrumentId,rule,true);
    rules.active.add(rule);
  }
  private async pump(input:MarketObservation,state:InstrumentState) {
    const {instrumentId:id,eventAt,receivedAt,receivedMono}=input;
    const opened=this.pumps.get(id);
    if(opened) {
      if(input.kind!=='trade') return;
      const next=trackPump(opened,input.price,eventAt);
      const important=next.peak!==opened.peak || next.low!==opened.low || next.closedAt!==null ||
        Object.keys(next.marks).length!==Object.keys(opened.marks).length;
      this.pumps.set(id,next);
      if(important) await this.savePump(id,next);
      return;
    }
    const settings=this.settings.value;
    if(input.kind==='liquidation'||!settings.pump.enabled||eventAt<(this.pumpCool.get(id)??0)) return;
    const price=state.rules.lastPrice?.price;
    if(!price) return;
    const needed=Math.ceil(settings.pump.windowSec/180)+20;
    // Avoid constructing an hour of bars on every trade far below the price threshold.
    const reference=state.rules.price.reference(eventAt-settings.pump.windowSec*1000,settings.price_slow.referenceAgeSec*1000);
    if(!reference) return;
    if((Number(price)/Number(reference.price)-1)*100+1e-8<Number(settings.pump.percent)) {
      state.pumpBlocked=false;
      state.guardPumpBlocked=false;
      return;
    }
    // Consume this rising episode once, before allocating chart evidence or querying storage.
    if(this.btcGuard.blocked(id,receivedAt)) {
      if(!state.guardPumpBlocked) this.btcGuard.suppress(id);
      state.guardPumpBlocked=true;
      return;
    }
    if(state.guardPumpBlocked) return;
    const evidence=state.rules.pump(eventAt,settings,state.candles.chart(needed));
    if(state.pumpBlocked) {
      if(evidence===null) state.pumpBlocked=false;
      return;
    }
    if(!evidence) return;
    const candidate:Candidate={instrumentId:id,marketAt:eventAt,receivedAt,episodeKey:String(eventAt),ruleId:'pump',
      settingsVersion:this.settings.version,evidence};
    const config={p0:evidence.reference,price:evidence.price,config:settings.pump};
    const signal=await this.commit(candidate,state,0,receivedMono,config);
    if(signal) this.pumps.set(id,createPump(signal.id,id,eventAt,config.p0,config.price,config.config));
    else {
      const cooldown=await this.store.pumpCooldown(id);
      if(cooldown) this.pumpCool.set(id,cooldown);
    }
  }
  private async savePump(id:string,episode:PumpEpisode) {
    await this.store.savePump(episode);
    this.persistedPumpAt.set(id,episode.lastAt);
    if(episode.closedAt!==null) {
      this.pumpCool.set(id,episode.coolUntil??episode.closedAt);
      this.pumps.delete(id);
    }
    try{this.output.publishPump?.(episode.id);}
    catch(error){console.error('Не удалось опубликовать обновление пампа',error);}
  }
  private async flushPanels(){
    // Values are immutable. Never clear a newer update to the same minute
    // while the snapshot is being written, or discard a failed snapshot.
    const oi=new Map(this.pendingOi),liq=new Map(this.pendingLiq);
    await this.store.savePanels(oi,liq);
    for(const [key,value] of oi)if(this.pendingOi.get(key)===value)this.pendingOi.delete(key);
    for(const [key,value] of liq)if(this.pendingLiq.get(key)===value)this.pendingLiq.delete(key);
  }
  private async maintainInstrument(id:string,now:number){
    const pump=this.pumps.get(id);
    if(pump){
      if(now>=pump.at+pump.config.trackingSec*1000){
        await this.savePump(id,trackPump({...pump,coverageGap:pump.coverageGap||!this.states.has(id)},null,now));
      }else if(pump.lastAt>(this.persistedPumpAt.get(id)??0)){
        await this.savePump(id,pump);
      }
    }
    const rules=this.states.get(id)?.rules;
    if(rules?.lastMarketAt&&rules.active.has('liq')&&rules.liquidationDecision(rules.lastMarketAt,this.settings.value)===null){
      await this.store.setActive(id,'liq',false);
      rules.active.delete('liq');
    }
  }
  private maintenanceIds(){
    const ids=new Set(this.pumps.keys());
    for(const [id,state] of this.states)if(state.rules.active.has('liq'))ids.add(id);
    return ids;
  }
  maintenance(now:number,live:boolean) {
    // Replay and final shutdown require an ordered checkpoint. The live
    // ticker already prevents overlapping maintenance calls.
    if(!live||this.trace)return this.serial(async()=>{
      if(live)this.trace?.write({kind:'tick',at:now});
      await this.flushPanels();
      if(live)for(const id of this.maintenanceIds())await this.maintainInstrument(id,now);
      await this.publishCommitted();
    });
    const jobs=[this.flushPanels(),this.publishCommitted()];
    for(const id of this.maintenanceIds())jobs.push(this.forInstrument(id,()=>this.maintainInstrument(id,now)));
    return Promise.allSettled(jobs).then(results=>{
      for(const result of results)if(result.status==='rejected')throw result.reason;
    });
  }
  private changeSettings(settings:SettingsVersion) {
    const previous=this.settings;
    this.settings=settings;
    this.btcGuard.configure(settings.value.btcGuard);
    const pumpChanged=JSON.stringify(previous.value.pump)!==JSON.stringify(settings.value.pump);
    const volumeChanged=JSON.stringify(previous.value.volume)!==JSON.stringify(settings.value.volume);
    if(!pumpChanged&&!volumeChanged)return;
    for(const state of this.states.values()) {
      if(volumeChanged)state.baselineAt=-1;
      if(pumpChanged) {
        const needed=Math.ceil(settings.value.pump.windowSec/180)+20;
        state.pumpBlocked=Boolean(state.rules.pump(state.rules.lastMarketAt,settings.value,state.candles.chart(needed)));
      }
      const current=state.candles.current;
      const config=settings.value.volume;
      if(volumeChanged && current &&
        volumeEvidence(current,volumeBaseline(current.openAt,state.candles.before(current.openAt,config.bars),config),config)) {
        state.episode=current.openAt;
      }
    }
  }
  private publish(id:string,bar:Bar) {
    const pending=this.barOutput.get(id);
    if(pending && pending.bar.openAt===bar.openAt && !bar.final) {
      pending.bar=bar;
      return;
    }
    if(pending) {
      clearTimeout(pending.timer);
      this.barOutput.delete(id);
      if(pending.bar.openAt!==bar.openAt) this.output.publishBar(id,pending.bar);
    }
    if(bar.final) {this.output.publishBar(id,bar);return;}
    const entry={at:Date.now(),bar,timer:setTimeout(()=>{
      this.barOutput.delete(id);
      this.output.publishBar(id,entry.bar);
    },125)};
    this.barOutput.set(id,entry);
  }
}

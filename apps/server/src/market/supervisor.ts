import {setTimeout as sleep} from 'node:timers/promises';
import {bucket,intervalMs} from '../../../../packages/contracts/src/market.ts';
import type {Bar,Instrument,SourceState,Trade} from '../../../../packages/contracts/src/market.ts';
import type {Adapter,MarketObservation} from '../exchanges/adapter.ts';
import {manageStream} from '../exchanges/handover.ts';
import {checkCatalogue,eligible} from './universe.ts';
import type {Engine} from './engine.ts';
import {defaultBtcGuard} from '../../../../packages/contracts/src/btc-guard.ts';

// Only a requested shutdown may finish queued work after a global abort.
// In particular, losing the database lease must stop processing immediately.
export const gracefulMarketStop=new DOMException('Market shutdown','AbortError');
const refreshMs=300_000;
const limit=30_000;
const maxLag=20_000;
const concurrency=8;
const restRetryMs=15_000;

// Capacity is shared with warmup and the current batch. The caller frees one
// slot on overflow. A ring avoids copying the backlog on each eviction.
class LiveQueue {
  private rows:(MarketObservation|undefined)[]=[];
  private head=0;
  length=0;
  get first(){return this.rows[this.head];}
  push(event:MarketObservation){
    this.rows[(this.head+this.length)%limit]=event;
    this.length++;
  }
  shift(){
    const event=this.rows[this.head]!;
    this.rows[this.head]=undefined;
    this.length--;
    this.head=this.length?(this.head+1)%limit:0;
    return event;
  }
}

async function distribute<T>(items:T[],fn:(item:T)=>Promise<void>,workersLimit=concurrency) {
  let index=0;
  const workers=await Promise.allSettled(Array.from({length:Math.min(items.length,workersLimit)},async ()=>{
    while(index<items.length) await fn(items[index++]);
  }));
  const failed=workers.find(worker=>worker.status==='rejected');
  if(failed) throw failed.reason;
}
type Group={desired:Map<string,Instrument>;warmed:Set<string>;state:SourceState['state'];reason?:string;lastTrade:number;awaitingTrade:boolean;
  stop:AbortController;task?:Promise<void>};

type Diagnostic={cap?:number;symbol?:string};
type Log=Pick<import('fastify').FastifyBaseLogger,'error'|'warn'>;

export function checkMarketHealth(engine:Engine,now=Date.now()) {
  const settings=engine.settings.value;
  if(settings.exchanges.includes('binance')&&settings.density?.enabled!==false&&
      (!engine.density||engine.density.diagnostic(now).status==='stalled')){
    throw Error('Нет свежих стаканов Binance');
  }
  for(const exchange of engine.settings.value.exchanges) {
    const source=engine.sources[exchange];
    // A successful catalogue can legitimately yield no subscriptions.
    const idle=source?.state==='warming' && source.active>0 && !source.selected && !source.unavailableIds;
    const at=engine.lastStreamAt[exchange];
    if(!source || now-source.at>60_000 || (!idle && (source.state!=='live' || at===undefined || now-at>60_000))) {
      throw Error('Нет свежих данных '+exchange);
    }
  }
}

export async function supervise(adapter:Adapter,engine:Engine,outer:AbortSignal,diagnostic?:Diagnostic,log?:Log) {
  while(!outer.aborted) {
    const failure=new AbortController();
    try {
      await run(adapter,engine,AbortSignal.any([outer,failure.signal]),diagnostic,log,err=>failure.abort(err));
      if(failure.signal.aborted) throw failure.signal.reason;
    }catch(err){
      if(outer.aborted) return;
      log?.error({err,exchange:adapter.exchange},'Цикл биржи остановлен, повторный запуск через 5 с');
      await sleep(5000,undefined,{signal:outer}).catch(()=>{});
    }
  }
}

async function run(adapter:Adapter,engine:Engine,outer:AbortSignal,diagnostic:Diagnostic|undefined,log:Log|undefined,fail:(err:unknown)=>void) {
  const exchange=adapter.exchange;
  const groups=new Set<Group>();
  const stopping=new Set<Promise<void>>();
  const groupSize=adapter.grouping?.size??Infinity;
  let scan=new Set<string>();
  let active=0;
  let revision=-1,workspaceRevision=-1,priceAlertRevision=-1,refreshAt=0,retryAt=0;
  let catalogueIssue:string|undefined;
  let catalogue:{universe:Instrument[];pins:string[];known:Set<string>}|undefined;
  let previousAlerts=new Set<string>();
  let idle:SourceState['state']='connecting';

  function report() {
    if(outer.aborted) return;
    const at=Date.now();
    const all=[...groups];
    const desiredIds=new Set(all.flatMap(group=>[...group.desired.keys()]));
    const missingAlertIds=(engine.priceAlerts?.instrumentIds()??[]).filter(id=>id.startsWith(exchange+':')&&!desiredIds.has(id));
    const unavailableIds=[...new Set([...missingAlertIds,...all.flatMap(group=>[...group.desired.keys()].filter(id=>group.awaitingTrade||!group.warmed.has(id)))])];
    const live=all.some(group=>group.warmed.size>0&&!group.awaitingTrade);
    const recovering=all.filter(group=>group.state==='recovering'||group.awaitingTrade);
    const state=live?'live':recovering.length?'recovering':all.some(group=>group.state==='warming')?'warming':
      all.length?'subscribing':idle;
    const lastTrade=Math.max(0,...all.filter(group=>group.warmed.size).map(group=>group.lastTrade));
    const reason=catalogueIssue??(recovering.length>0&&live?`Восстановление · ${unavailableIds.length} инструментов`:
      all.find(group=>group.reason)?.reason??(idle==='warming'&&!all.length?'Нет инструментов, прошедших отбор':
        diagnostic?'Ограничение диагностики':undefined));
    const readyByRule=state==='live'?engine.readiness(exchange):undefined;
    engine.status(exchange,{state,at,active,selected:scan.size,ready:readyByRule?.volume??0,reason,readyByRule,
      lagMs:lastTrade?Math.max(0,at-lastTrade):undefined,unavailableIds:all.length||unavailableIds.length?unavailableIds:undefined});
  }

  function retire(group:Group) {
    groups.delete(group);
    group.stop.abort();
    if(group.task) {
      const task=group.task;
      stopping.add(task);
      void task.finally(()=>stopping.delete(task));
    }
  }

  function reconcile(instruments:Instrument[],nextScan:Set<string>) {
    const remaining=new Map(instruments.map(item=>[item.id,item]));
    for(const group of groups) {
      for(const id of group.desired.keys()) {
        const item=remaining.get(id);
        if(item) {group.desired.set(id,item);remaining.delete(id);}
        else {
          group.desired.delete(id);
          group.warmed.delete(id);
          engine.drop(id);
        }
      }
    }
    scan=nextScan;
    // At startup the catalogue is sorted by turnover. Spread the busiest Binance
    // contracts across sockets, preserving existing subscriptions on refresh.
    const spread=exchange==='binance'&&!groups.size&&Number.isFinite(groupSize);
    const target=spread?Math.ceil(remaining.size/groupSize):0;
    for(const [id,item] of remaining) {
      let group=groups.size<target?undefined:[...groups].find(g=>g.desired.size<groupSize);
      if(group&&spread)for(const other of groups)if(other.desired.size<group.desired.size)group=other;
      if(!group) {
        group={desired:new Map(),warmed:new Set(),state:'subscribing',lastTrade:0,awaitingTrade:false,stop:new AbortController()};
        groups.add(group);
      }
      group.desired.set(id,item);
    }
    for(const group of groups) {
      if(!group.desired.size) retire(group);
      else if(!group.task) group.task=superviseGroup(adapter,engine,group,()=>scan,report,AbortSignal.any([outer,group.stop.signal]),log).catch(fail);
      for(const id of group.warmed) engine.setScanning(id,scan.has(id));
    }
  }

  try {
    while(!outer.aborted) {
      if(!engine.settings.value.exchanges.includes(exchange)) {
        reconcile([],new Set());
        idle='off';catalogue=undefined;catalogueIssue=undefined;refreshAt=0;retryAt=0;
      } else if(Date.now()>=retryAt&&(Date.now()>=refreshAt||engine.settings.version!==revision||engine.workspaceRevision!==workspaceRevision||(engine.priceAlerts?.revision??0)!==priceAlertRevision)) {
        idle='connecting';
        if(!groups.size) report();
        const requestedRevision=engine.settings.version;
        const requestedWorkspace=engine.workspaceRevision;
        const requestedAlerts=engine.priceAlerts?.revision??0;
        try {
          // A level edit on either venue changes the shared revision. Reuse
          // this venue's fresh catalogue unless a new symbol needs discovery.
          const requestedIds=new Set(engine.priceAlerts?.instrumentIds()??[]);
          const known=catalogue?.known;
          const reuse=known&&Date.now()<refreshAt&&requestedRevision===revision&&requestedWorkspace===workspaceRevision&&
            ![...requestedIds].some(id=>id.startsWith(exchange+':')&&!previousAlerts.has(id)&&!known.has(id));
          if(!catalogue||!reuse){
            const universe=await adapter.loadUniverse(outer,(discarded,total)=>{
              log?.warn({exchange,discarded,total},'Отфильтрованы строки каталога биржи');
            });
            checkCatalogue(universe.length,active);
            const workspace=await engine.store.workspace();
            await engine.store.saveInstruments(exchange,universe);
            if(outer.aborted) break;
            catalogue={universe,pins:workspace.value.pins,known:new Set(universe.map(item=>item.id))};
          }
          const {universe,pins}=catalogue;
          active=universe.length;
          const settings=engine.settings.value;
          const filtered=universe.filter(item=>eligible(item,settings)&&(diagnostic?.symbol===undefined||item.symbol===diagnostic.symbol))
            .sort((a,b)=>Number(b.turnover24h)-Number(a.turnover24h));
          const scanned=diagnostic?.cap===undefined?filtered:filtered.slice(0,diagnostic.cap);
          const chartOnly=diagnostic||!settings.exchanges.includes(exchange)?[]:universe.filter(item=>pins.includes(item.id));
          // Include levels edited while the network request was in flight.
          const alertIds=reuse?requestedIds:new Set(engine.priceAlerts?.instrumentIds()??[]);
          const alertOnly=diagnostic?[]:universe.filter(item=>alertIds.has(item.id));
          const guardOnly=diagnostic||!(settings.btcGuard??defaultBtcGuard).enabled?[]:universe.filter(item=>item.symbol==='BTCUSDT');
          const pinned=exchange==='binance'&&!diagnostic&&settings.density?.enabled
            ?universe.filter(i=>settings.density!.pins.includes(i.symbol)):[];
          const desired=[...new Map([...scanned,...pinned,...chartOnly,...alertOnly,...guardOnly].map(item=>[item.id,item])).values()];
          reconcile(desired,new Set(scanned.map(item=>item.id)));
          engine.formations?.catalogue(desired,Date.now());
          if(exchange==='binance')engine.density?.catalogue([...new Set([...scanned,...pinned])],Date.now());
          idle=settings.exchanges.includes(exchange)?'warming':'off';
          catalogueIssue=undefined;
          revision=requestedRevision;
          workspaceRevision=requestedWorkspace;
          priceAlertRevision=requestedAlerts;
          previousAlerts=requestedIds;
          if(!reuse)refreshAt=Date.now()+refreshMs;
        } catch(error) {
          if(outer.aborted) break;
          idle='recovering';
          log?.warn({exchange,err:error},'Не удалось обновить каталог биржи');
          catalogueIssue=`Каталог ${exchange==='binance'?'Binance':'Bybit'} недоступен · ${error instanceof Error?error.message:String(error)}`;
          retryAt=Date.now()+restRetryMs;
        }
      }
      report();
      await sleep(2000,undefined,{signal:outer}).catch(()=>{});
    }
  }finally{
    for(const group of groups) retire(group);
    await Promise.allSettled(stopping);
  }
}

async function superviseGroup(adapter:Adapter,engine:Engine,group:Group,scan:()=>ReadonlySet<string>,report:()=>void,outer:AbortSignal,log?:Log) {
  const exchange=adapter.exchange;
  // Two smaller Binance groups share the former eight concurrent history reads.
  const historyWorkers=exchange==='binance'?4:concurrency;
  let delay=1000;
  let gaps:{at:number;ids:string[]}|undefined;
  let gapReason='Переподключение';
  function update(state:SourceState['state'],reason?:string) {
    if(group.state===state&&group.reason===reason) return;
    group.state=state;
    group.reason=reason;
    report();
  }
  while(!outer.aborted) {
    const controller=new AbortController();
    const signal=AbortSignal.any([outer,controller.signal]);
    let stream:ReturnType<typeof manageStream>|undefined;
    let pumping:Promise<void>|undefined;
    let wake:NodeJS.Timeout|undefined;
    let polling:Promise<void>|undefined;
    let warmingOi:Promise<void>|undefined;
    let repair:Promise<void>|undefined;
    let warmRetry:Promise<void>|undefined;
    let replacement:Promise<void>|undefined;
    let failure:string|undefined;
    let streamEnd:string|undefined;
    const queue=new LiveQueue();
    const warmed=group.warmed;
    let selectedMap=new Map(group.desired);
    const loading=new Map<string,MarketObservation[]>();
    const skipped=new Map<string,number>();
    const deferred=new Map<string,number>();
    let buffered=0;
    let paused=false,bufferedSince=Infinity,batchSince=Infinity,inFlight=0;
    function measure(){
      const depth=buffered+queue.length+inFlight;
      const oldest=Math.min(bufferedSince,batchSince,queue.first?.receivedAt??Infinity);
      engine.metrics.queue(exchange,depth,depth?Date.now()-oldest:0,group);
      // Only a drainable live queue may pause a socket. Waiting for REST
      // history must never prevent subscription acknowledgements.
      if(signal.aborted)return;
      if(!paused&&queue.length>=limit*.75){paused=true;stream?.setPaused(true);}
      else if(paused&&queue.length<=limit*.25){paused=false;stream?.setPaused(false);}
    }
    function refreshBuffered(){
      bufferedSince=Infinity;
      for(const rows of loading.values())if(rows.length)bufferedSince=Math.min(bufferedSince,rows[0].receivedAt);
      measure();
    }
    let lastTrade=0;
    // Checked trades keep their identity when they enter the market queue.
    // Use the same short sorting window, independent of slow detector writes.
    const watched:Trade[]=[];
    let priceWake:NodeJS.Timeout|undefined,pricesInline=false;
    function flushPrices(){
      clearTimeout(priceWake);
      priceWake=undefined;
      if(canProcess()){
        watched.sort((a,b)=>a.eventAt-b.eventAt);
        for(const trade of watched){
          if(!group.desired.has(trade.instrumentId)||!engine.priceAlerts?.watches(trade.instrumentId))continue;
          // If the bounded alert queue fills, stay on the ordered market
          // path until it drains. Never let a later trade overtake this one.
          if(!engine.observePriceEarly(trade)){pricesInline=true;break;}
        }
      }
      watched.length=0;
    }
    type Loss={at:number;tradeGap:boolean};
    const lost=new Map<string,Loss>();
    function discard(event:MarketObservation,loss=lost) {
      if(event.kind==='trade'&&watched.length)flushPrices();
      const previous=loss.get(event.instrumentId);
      loss.set(event.instrumentId,{at:Math.min(previous?.at??Infinity,event.eventAt),
        tradeGap:!!previous?.tradeGap||(event.kind==='trade'&&(!engine.priceAlerts||!engine.priceChecked(event)))});
      engine.metrics.drop(exchange,1);
    }
    // Reset detectors immediately. A slow diagnostic INSERT must not age out
    // the remaining queue. Coalesce pending losses into one group interval.
    const pendingGaps=new Set<string>();
    let gapStart=Infinity,gapEnd=0,gapWrite:Promise<void>|undefined;
    async function flushGaps(){
      while(pendingGaps.size){
        const ids=[...pendingGaps],from=gapStart,to=gapEnd;
        pendingGaps.clear();
        gapStart=Infinity;
        try {await engine.store.groupGap(exchange,from,to,'Перегрузка очереди рынка',ids);}
        catch(err){log?.warn({exchange,err},'Сбой записи пропусков при перегрузке');}
      }
      gapWrite=undefined;
    }
    function recordLoss(loss=lost) {
      const ids=[...loss.keys()].filter(id=>group.desired.has(id));
      const at=Date.now();
      for(const id of ids){
        gapStart=Math.min(gapStart,loss.get(id)!.at,at);
        pendingGaps.add(id);
      }
      const priceIds=ids.filter(id=>loss.get(id)!.tradeGap);
      loss.clear();
      if(!ids.length)return;
      gapEnd=at;
      engine.reset(exchange,at,ids,priceIds);
      gapWrite??=Promise.resolve().then(flushGaps);
    }

    function schedule() {
      if(!wake&&!pumping&&!signal.aborted) wake=setTimeout(()=>{wake=undefined;pump();},70);
    }
    let disconnectedAt:number|undefined,processingFailed=false;
    const canProcess=()=>!signal.aborted||(!processingFailed&&
      (outer.aborted?outer.reason===gracefulMarketStop:disconnectedAt!==undefined));
    async function processOrdered(events:MarketObservation[]) {
      // A new overflow belongs after the current batch. An expired event
      // inside it must instead reset its detector before the next fresh one.
      let expired:Map<string,Loss>|undefined;
      for(const event of events){
        if(!canProcess())break;
        if(!group.desired.has(event.instrumentId)){inFlight--;continue;}
        const deadline=event.receivedAt+maxLag;
        if(expired?.size&&Date.now()<=deadline)recordLoss(expired);
        if(Date.now()>deadline||await engine.observe(event,deadline)===false){
          discard(event,expired??=new Map());
        }else if(event.kind==='trade'){
          group.lastTrade=lastTrade=Math.max(lastTrade,event.eventAt);
          if(!signal.aborted&&group.awaitingTrade){
            group.awaitingTrade=false;
            report();
          }
        }
        inFlight--;
      }
      if(expired?.size)recordLoss(expired);
    }
    async function processBatch(batch:MarketObservation[]){
      // Trace and BTC guard transitions require the original market order.
      if(engine.trace||batch.length<2||group.desired.size===1)return processOrdered(batch);
      const lanes=new Map<string,MarketObservation[]>();
      const flush=async()=>{
        if(lanes.size===1)await processOrdered(lanes.values().next().value!);
        else if(lanes.size)await distribute([...lanes.values()],processOrdered);
        lanes.clear();
      };
      for(const event of batch){
        if(event.kind==='trade'&&event.instrumentId.endsWith(':BTCUSDT')){
          await flush();
          await processOrdered([event]);
          continue;
        }
        let lane=lanes.get(event.instrumentId);
        if(!lane)lanes.set(event.instrumentId,lane=[]);
        lane.push(event);
      }
      await flush();
    }
    function pump() {
      if(pumping||!queue.length||!canProcess()) return;
      pumping=(async ()=>{
        while(queue.length&&canProcess()) {
          if(watched.length)flushPrices();
          const now=Date.now();
          while(queue.first && now-queue.first.receivedAt>maxLag) discard(queue.shift());
          if(lost.size) recordLoss();
          const batch:MarketObservation[]=[];
          while(queue.length&&batch.length<256)batch.push(queue.shift());
          batchSince=batch[0]?.receivedAt??Infinity;
          inFlight=batch.length;
          measure();
          batch.sort((a,b)=>a.eventAt-b.eventAt);
          await processBatch(batch);
          inFlight=0;batchSince=Infinity;
          measure();
        }
        if(lost.size) recordLoss();
        measure();
      })().catch(error=>{processingFailed=true;failure=String(error);controller.abort();}).finally(()=>{
        pumping=undefined;
        if(!queue.length)pricesInline=false;
        if(queue.length) schedule();
      });
    }
    function discardBuffered(pending:MarketObservation[]) {
      const old=pending.shift()!;
      if(!pending.length)loading.delete(old.instrumentId);
      if(!skipped.has(old.instrumentId))skipped.set(old.instrumentId,old.eventAt);
      buffered--;
      refreshBuffered();
      engine.metrics.drop(exchange,1);
    }
    function observe(event:MarketObservation) {
      if(!selectedMap.has(event.instrumentId)||!group.desired.has(event.instrumentId)||signal.aborted)return;
      event={...event,receivedMono:performance.now()};
      const ready=warmed.has(event.instrumentId);
      if(event.kind==='trade'&&engine.priceAlerts?.watches(event.instrumentId)){
        if(!ready)engine.observePriceEarly(event);
        else if(!pricesInline&&!engine.trace){
          watched.push(event);
          if(watched.length>=256)flushPrices();
          else priceWake??=setTimeout(flushPrices,70);
        }
      }
      if(!ready&&deferred.has(event.instrumentId)){engine.metrics.drop(exchange,1);return;}
      const pending=ready?undefined:loading.get(event.instrumentId)??[];
      const full=buffered+queue.length+inFlight>=limit;
      // One slot satisfies both limits. Keep an overflow local to the warming
      // instrument when possible, without resetting another live detector.
      if(pending?.length&&(pending.length>=512||full))discardBuffered(pending);
      else if(full){
        if(queue.length)discard(queue.shift());
        else discardBuffered(loading.values().next().value!);
      }
      if(!pending){queue.push(event);measure();schedule();return;}
      pending.push(event);
      loading.set(event.instrumentId,pending);
      buffered++;
      bufferedSince=Math.min(bufferedSince,event.receivedAt);
      measure();
    }
    try {
      if(!selectedMap.size) break;
      update('subscribing');
      const symbols=()=>[...selectedMap.values()];
      stream=manageStream((ids,deliver)=>adapter.subscribe(ids,deliver,signal,true,()=>engine.metrics.badFrame(exchange)),
        symbols().map(item=>item.symbol),observe,event=>Date.now()-event.eventAt<=maxLag);
      void stream.done.then(reason=>{
        if(!signal.aborted)disconnectedAt=Date.now();
        streamEnd=reason;failure??=reason;controller.abort();
      });
      await stream.ready.catch(error=>{
        streamEnd=error instanceof Error?error.message:'Ошибка открытия WebSocket';
        throw error;
      });
      const observedAt=Date.now();
      if(gaps) {
        await engine.store.groupGap(exchange,gaps.at,observedAt,gapReason,gaps.ids);
        gaps=undefined;
      }
      update('warming');
      async function warm(item:Instrument,observedAt:number,initial:boolean) {
        if(signal.aborted||!group.desired.has(item.id)) return;
        const depth=Math.max(engine.settings.value.chartDepth,engine.settings.value.volume.bars+1,Math.ceil(engine.settings.value.pump.windowSec/180)+20);
        const before=bucket(observedAt);
        // Always refresh the newest 99 candles. Reuse an older prefix only
        // when every 3m slot contains a final exchange candle (revision 0).
        // A Binance request below 100 candles costs one weight instead of two.
        let prefix:Bar[]=[];
        if(depth>99&&engine.store.bars){
          const end=before-99*intervalMs,count=depth-99;
          const saved=await engine.store.bars(item.id,end,count).catch(()=>[]);
          if(signal.aborted||!group.desired.has(item.id))return;
          if(saved.length===count&&saved.every((bar,i)=>bar.openAt===end-(count-i)*intervalMs&&
            bar.final&&bar.quality==='complete'&&bar.revision===0))prefix=saved;
        }
        let history;
        try{history=await adapter.loadHistory(item.symbol,before,depth-prefix.length,signal);}
        catch(error){
          if(signal.aborted||!group.desired.has(item.id))return;
          log?.warn({exchange,symbol:item.symbol,err:error},'Повтор загрузки истории инструмента');
          const lost=loading.get(item.id)??[];
          if(!skipped.has(item.id)) skipped.set(item.id,lost[0]?.eventAt??observedAt);
          buffered-=lost.length;
          if(lost.length)engine.metrics.drop(exchange,lost.length);
          loading.delete(item.id);
          refreshBuffered();
          engine.setScanning(item.id,false);
          deferred.set(item.id,Date.now()+restRetryMs);
          return;
        }
        if(signal.aborted||!group.desired.has(item.id)) return;
        await engine.store.saveBars(item.id,history);
        if(signal.aborted||!group.desired.has(item.id)) return;
        await engine.seedLive(item.id,prefix.length?prefix.concat(history):history,observedAt);
        if(signal.aborted) return;
        if(!group.desired.has(item.id)) {engine.drop(item.id);return;}
        engine.setScanning(item.id,scan().has(item.id));
        const bufferedMessages=loading.get(item.id)??[];
        // Use the same receipt deadline as the live queue. The pump checks
        // it again before each observation, including after a slow write.
        const cut=Date.now()-maxLag;
        const fresh=bufferedMessages.filter(event=>event.receivedAt>=cut);
        if(fresh.length<bufferedMessages.length)engine.metrics.drop(exchange,bufferedMessages.length-fresh.length);
        const overflow=skipped.get(item.id);
        const omitted=overflow??(fresh.length<bufferedMessages.length?bufferedMessages[0].eventAt:undefined);
        const start=omitted===undefined?observedAt:Math.max(observedAt,fresh.find(event=>event.kind==='trade')?.eventAt??Date.now());
        engine.announceSeed(item.id,start);
        buffered-=bufferedMessages.length;
        loading.delete(item.id);
        skipped.delete(item.id);
        deferred.delete(item.id);
        warmed.add(item.id);
        for(const event of fresh) if(event.eventAt>=start || event.kind==='mark' || event.kind==='oi') queue.push(event);
        refreshBuffered();
        if(omitted!==undefined) {
          const reason=initial?'Часть стартового буфера устарела, свеча прогревается заново':
            'История инструмента догружена после сбоя REST';
          await engine.store.gap(exchange,Math.min(omitted,start),start,reason,item.id);
          if(initial&&!signal.aborted) update('warming',reason);
        }
        if(queue.length) schedule();
      }
      const warmBatch=(items:Instrument[],initial:boolean)=>distribute(items,async item=>{
        const before=initial?observedAt:Date.now();
        try{
          await warm(item,before,initial);
          if(!initial&&warmed.has(item.id)&&scan().has(item.id)) await warmOi(item,before);
        }catch(error){
          failure??=error instanceof Error?error.message:String(error);
          controller.abort();
          throw error;
        }
      },historyWorkers);
      await warmBatch(symbols(),true);
      const poll=adapter.pollOi;
      polling=poll?.(()=>symbols().filter(x=>scan().has(x.id)&&warmed.has(x.id)).map(x=>x.symbol),observe,signal).catch(error=>{
        if(!signal.aborted) console.warn(exchange,'OI:',error instanceof Error?error.message:String(error));
      });
      const loadOi=adapter.loadOiHistory;
      async function warmOi(item:Instrument,before:number) {
        if(!loadOi||signal.aborted) return;
        try {await engine.mergeOiHistory(item.id,await loadOi(item.symbol,before,85,signal));}
        catch(error) {if(!signal.aborted) console.warn(exchange,'история OI:',error instanceof Error?error.message:String(error));}
      }
      // The shared chart network runs only one background request at a time.
      // Keep at most one historical OI request queued per group during startup.
      if(loadOi) warmingOi=(async()=>{
        for(const item of symbols()){
          if(signal.aborted)break;
          if(scan().has(item.id)&&warmed.has(item.id))await warmOi(item,observedAt);
        }
      })();
      const reportGroup=()=>update(warmed.size?'live':'warming',deferred.size?'Ожидают историю · '+deferred.size:undefined);
      reportGroup();
      let stableSince=Date.now();
      const rotationMs=adapter.grouping?.rotationMs??Infinity;
      const rotationJitter=Math.min(60_000,rotationMs/10);
      let rotateAt=observedAt+rotationMs-Math.random()*rotationJitter;
      let replaceAfter=0;
      const repairAt=new Map<string,number>();
      while(!signal.aborted) {
        await sleep(2000,undefined,{signal});
        if(!warmRetry&&deferred.size) {
          const due=symbols().filter(item=>group.desired.has(item.id)&&(deferred.get(item.id)??Infinity)<=Date.now()).slice(0,historyWorkers);
          if(due.length) warmRetry=warmBatch(due,false).catch(()=>{}).finally(()=>{warmRetry=undefined;});
        }
        if(!repair) {
          repair=(async ()=>{
            const work=symbols().flatMap(item=>{
              if(!warmed.has(item.id)||Date.now()-(repairAt.get(item.id)??0)<18_000) return [];
              const range=engine.repairRange(item.id);
              return range?[{item,range}]:[];
            }).slice(0,24);
            await distribute(work,async ({item,range})=>{
              try {
                repairAt.set(item.id,Date.now());
                const limit=Math.min(500,Math.ceil((range.before-range.first)/180000)+1);
                const bars=await adapter.loadHistory(item.symbol,range.before,limit,signal);
                if(!signal.aborted) await engine.restoreBars(item.id,bars.filter(bar=>bar.openAt>=range.first));
              }catch(error) {if(!signal.aborted) console.warn(exchange,'дозагрузка свечей:',error instanceof Error?error.message:String(error));}
            },historyWorkers);
          })().catch(err=>log?.warn({exchange,err},'Сбой восстановления свечей')).finally(()=>{repair=undefined;});
        }
        const now=Date.now();
        if(!warmed.size || group.awaitingTrade) stableSince=now;
        else if(now-stableSince>=60_000) delay=1000;
        const changed=selectedMap.size!==group.desired.size||[...group.desired.keys()].some(id=>!selectedMap.has(id));
        if(!replacement&&!warmRetry&&now>=replaceAfter&&(changed||now>=rotateAt)) {
          const next=new Map(group.desired);
          const additions=[...next.values()].filter(item=>!selectedMap.has(item.id));
          const replacementAt=Date.now();
          let switchedAt=0;
          let affected:string[]=[];
          let coverageReset:Promise<void>|undefined;
          replacement=stream.replace([...next.values()].map(item=>item.symbol),()=>{
            switchedAt=Date.now();
            affected=[...next.keys()].filter(id=>warmed.has(id));
            // Independent connections cannot prove deduplication or full delivery of
            // liquidation messages around the switch. Warm only that rolling window.
            coverageReset=engine.resetLiquidations(exchange,switchedAt,affected);
            for(const id of selectedMap.keys()) if(!next.has(id)) {
              buffered-=loading.get(id)?.length??0;
              loading.delete(id);skipped.delete(id);deferred.delete(id);
            }
            selectedMap=next;
            refreshBuffered();
          }).then(async switched=>{
            if(!switched) {replaceAfter=Date.now()+restRetryMs;return;}
            await coverageReset;
            try {
              await engine.store.groupGap(exchange,replacementAt,switchedAt,'Смена потока: неполное покрытие ликвидаций',affected);
            } finally {
              // The connection has already switched; a failed gap write must not
              // strand additions outside both the warm and retry queues.
              rotateAt=Date.now()+rotationMs-Math.random()*rotationJitter;
              await warmBatch(additions,false);
            }
          }).catch(()=>{}).finally(()=>{replacement=undefined;});
        }
        reportGroup();
      }
    } catch(error) {
      failure??=error instanceof Error?error.message:String(error);
    } finally {
      controller.abort();
      clearTimeout(wake);
      if(watched.length)flushPrices();
      stream?.close();
      warmed.clear();
      group.lastTrade=0;
      group.awaitingTrade=true;
      if(!outer.aborted) {
        log?.warn({exchange,contracts:selectedMap.size,firstSymbol:selectedMap.values().next().value?.symbol,
          lastTradeAgeMs:lastTrade?Date.now()-lastTrade:null,queued:queue.length,buffered,
          reason:streamEnd?.replace(/wss?:\/\/\S+/gi,'WS').slice(0,160)??'Сбой запуска или обработки группы'},'Переподключение группы рынка');
        update('recovering',failure);
      }
      // Intake has stopped. Process the tail even if the 70 ms wake-up
      // hasn't fired yet. Keep the same freshness and subscription checks.
      pump();
      await pumping;
      group.lastTrade=0;
      await gapWrite;
      engine.metrics.queue(exchange,0,0,group);
      await Promise.allSettled([polling,warmingOi,repair,warmRetry,replacement]);
      const at=Date.now();
      if(stream) {
        if(deferred.size) await distribute([...deferred.keys()],async id=>{
          const from=skipped.get(id);
          if(from!==undefined&&from<at) await engine.store.gap(exchange,from,at,'Пропуск при догрузке истории после сбоя REST',id);
        }).catch(error=>console.warn(exchange,'запись пропусков:',error));
        const affected=[...selectedMap.keys()].filter(id=>group.desired.has(id));
        gaps??={at:lastTrade||disconnectedAt||at,ids:affected};
        gapReason=failure??gapReason;
        engine.reset(exchange,at,affected);
        for(const id of affected) engine.setScanning(id,false);
      }
    }
    if(!outer.aborted) {
      update('recovering',failure);
      await sleep(delay+Math.floor(Math.random()*delay/3),undefined,{signal:outer}).catch(()=>{});
      delay=Math.min(delay*2,45_000);
    }
  }
}

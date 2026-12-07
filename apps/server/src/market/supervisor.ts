import {setTimeout as sleep} from 'node:timers/promises';
import {bucket} from '../../../../packages/contracts/src/market.ts';
import type {Instrument,SourceState} from '../../../../packages/contracts/src/market.ts';
import type {Adapter,MarketObservation} from '../exchanges/adapter.ts';
import {manageStream} from '../exchanges/handover.ts';
import {TemporaryRestError} from '../exchanges/rest.ts';
import {eligible} from './universe.ts';
import type {Engine} from './engine.ts';
import {defaultBtcGuard} from '../../../../packages/contracts/src/btc-guard.ts';

const refreshMs=300_000;
const limit=30_000;
const maxLag=20_000;
const concurrency=8;
const restRetryMs=15_000;

async function distribute<T>(items:T[],fn:(item:T)=>Promise<void>) {
  let index=0;
  const workers=await Promise.allSettled(Array.from({length:Math.min(items.length,concurrency)},async ()=>{
    while(index<items.length) await fn(items[index++]);
  }));
  const failed=workers.find(worker=>worker.status==='rejected');
  if(failed) throw failed.reason;
}
type Group={desired:Map<string,Instrument>;warmed:Set<string>;state:SourceState['state'];reason?:string;lastTrade:number;awaitingTrade:boolean;
  stop:AbortController;task?:Promise<void>};

export async function supervise(adapter:Adapter,engine:Engine,outer:AbortSignal,diagnostic?:{cap?:number;symbol?:string}) {
  const exchange=adapter.exchange;
  const groups=new Set<Group>();
  const stopping=new Set<Promise<void>>();
  const groupSize=adapter.grouping?.size??Infinity;
  let scan=new Set<string>();
  let active=0;
  let revision=-1,workspaceRevision=-1,priceAlertRevision=-1,refreshAt=0,retryAt=0;
  let catalogueIssue:string|undefined;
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
    for(const [id,item] of remaining) {
      let group=[...groups].find(group=>group.desired.size<groupSize);
      if(!group) {
        group={desired:new Map(),warmed:new Set(),state:'subscribing',lastTrade:0,awaitingTrade:false,stop:new AbortController()};
        groups.add(group);
      }
      group.desired.set(id,item);
    }
    for(const group of groups) {
      if(!group.desired.size) retire(group);
      else if(!group.task) group.task=superviseGroup(adapter,engine,group,()=>scan,report,AbortSignal.any([outer,group.stop.signal]));
      for(const id of group.warmed) engine.setScanning(id,scan.has(id));
    }
  }

  try {
    while(!outer.aborted) {
      if(!engine.settings.value.exchanges.includes(exchange)) {
        reconcile([],new Set());
        idle='off';catalogueIssue=undefined;refreshAt=0;retryAt=0;
      } else if(Date.now()>=retryAt&&(Date.now()>=refreshAt||engine.settings.version!==revision||engine.workspaceRevision!==workspaceRevision||(engine.priceAlerts?.revision??0)!==priceAlertRevision)) {
        idle='connecting';
        if(!groups.size) report();
        const requestedRevision=engine.settings.version;
        const requestedWorkspace=engine.workspaceRevision;
        const requestedAlerts=engine.priceAlerts?.revision??0;
        try {
          const universe=await adapter.loadUniverse(outer);
          const workspace=await engine.store.workspace();
          await engine.store.saveInstruments(exchange,universe);
          if(outer.aborted) break;
          active=universe.length;
          const settings=engine.settings.value;
          const filtered=universe.filter(item=>eligible(item,settings)&&(diagnostic?.symbol===undefined||item.symbol===diagnostic.symbol))
            .sort((a,b)=>Number(b.turnover24h)-Number(a.turnover24h));
          const scanned=diagnostic?.cap===undefined?filtered:filtered.slice(0,diagnostic.cap);
          const chartOnly=diagnostic||!settings.exchanges.includes(exchange)?[]:universe.filter(item=>workspace.value.pins.includes(item.id));
          const alertIds=new Set(engine.priceAlerts?.instrumentIds()??[]);
          const alertOnly=diagnostic?[]:universe.filter(item=>alertIds.has(item.id));
          const guardOnly=diagnostic||!(settings.btcGuard??defaultBtcGuard).enabled?[]:universe.filter(item=>item.symbol==='BTCUSDT');
          const desired=[...new Map([...scanned,...chartOnly,...alertOnly,...guardOnly].map(item=>[item.id,item])).values()];
          reconcile(desired,new Set(scanned.map(item=>item.id)));
          idle=settings.exchanges.includes(exchange)?'warming':'off';
          catalogueIssue=undefined;
          revision=requestedRevision;
          workspaceRevision=requestedWorkspace;
          priceAlertRevision=requestedAlerts;
          refreshAt=Date.now()+refreshMs;
        } catch(error) {
          if(outer.aborted) break;
          idle='recovering';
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

async function superviseGroup(adapter:Adapter,engine:Engine,group:Group,scan:()=>ReadonlySet<string>,report:()=>void,outer:AbortSignal) {
  const exchange=adapter.exchange;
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
    const queue:MarketObservation[]=[];
    const warmed=group.warmed;
    let selectedMap=new Map(group.desired);
    const loading=new Map<string,MarketObservation[]>();
    const skipped=new Map<string,number>();
    const deferred=new Map<string,number>();
    const temporaryRest=(error:unknown)=>!signal.aborted&&error instanceof TemporaryRestError;
    let buffered=0;
    let lastTrade=0;

    function schedule() {
      if(!wake&&!pumping&&!signal.aborted) wake=setTimeout(()=>{wake=undefined;pump();},70);
    }
    function pump() {
      if(pumping||!queue.length||signal.aborted) return;
      pumping=(async ()=>{
        while(queue.length&&!signal.aborted) {
          const batch=queue.splice(0,Math.min(256,queue.length));
          engine.metrics.queue(exchange,buffered+queue.length,Date.now()-batch[0].receivedAt);
          batch.sort((a,b)=>a.eventAt-b.eventAt);
          for(const event of batch) {
            if(signal.aborted) break;
            if(!group.desired.has(event.instrumentId)) continue;
            if(Date.now()-event.receivedAt>maxLag) throw Error('Возросло отставание обработки рынка');
            if(event.kind==='trade') group.lastTrade=lastTrade=Math.max(lastTrade,event.eventAt);
            await engine.observe(event);
            if(!signal.aborted&&event.kind==='trade'&&group.awaitingTrade) {
              group.awaitingTrade=false;
              report();
            }
          }
        }
      })().catch(error=>{failure=String(error);controller.abort();}).finally(()=>{
        pumping=undefined;
        if(queue.length) schedule();
      });
    }
    function observe(event:MarketObservation) {
      if(!selectedMap.has(event.instrumentId)||!group.desired.has(event.instrumentId)||signal.aborted||deferred.has(event.instrumentId)) return;
      event={...event,receivedMono:performance.now()};
      if(buffered+queue.length>=limit) {
        failure='Переполнение очереди рынка';
        controller.abort();
        return;
      }
      if(warmed.has(event.instrumentId)){queue.push(event);schedule();return;}
      const pending=loading.get(event.instrumentId)??[];
      if(pending.length>=512) {
        if(!skipped.has(event.instrumentId)) skipped.set(event.instrumentId,pending[0].eventAt);
        pending.shift();
        buffered--;
      }
      pending.push(event);
      loading.set(event.instrumentId,pending);
      buffered++;
    }
    try {
      if(!selectedMap.size) break;
      update('subscribing');
      const symbols=()=>[...selectedMap.values()];
      stream=manageStream((ids,deliver)=>adapter.subscribe(ids,deliver,signal,true),symbols().map(item=>item.symbol),observe);
      void stream.done.then(reason=>{failure??=reason;controller.abort();});
      await stream.ready;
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
        let history;
        try{history=await adapter.loadHistory(item.symbol,before,depth,signal);}
        catch(error){
          if(!temporaryRest(error)) throw error;
          const lost=loading.get(item.id)??[];
          if(!skipped.has(item.id)) skipped.set(item.id,lost[0]?.eventAt??observedAt);
          buffered-=lost.length;
          loading.delete(item.id);
          engine.setScanning(item.id,false);
          deferred.set(item.id,Date.now()+restRetryMs);
          return;
        }
        if(signal.aborted||!group.desired.has(item.id)) return;
        await engine.store.saveBars(item.id,history);
        if(signal.aborted||!group.desired.has(item.id)) return;
        await engine.seedLive(item.id,history,observedAt);
        if(signal.aborted) return;
        if(!group.desired.has(item.id)) {engine.drop(item.id);return;}
        engine.setScanning(item.id,scan().has(item.id));
        const bufferedMessages=loading.get(item.id)??[];
        const cut=Date.now()-Math.floor(maxLag/3);
        const fresh=bufferedMessages.filter(event=>event.receivedAt>=cut);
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
      });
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
      if(loadOi) warmingOi=distribute(symbols().filter(x=>scan().has(x.id)&&warmed.has(x.id)),item=>warmOi(item,observedAt));
      const reportGroup=()=>update(warmed.size?'live':'warming',deferred.size?'Ожидают историю · '+deferred.size:undefined);
      reportGroup();
      delay=1000;
      const rotationMs=adapter.grouping?.rotationMs??Infinity;
      const rotationJitter=Math.min(60_000,rotationMs/10);
      let rotateAt=observedAt+rotationMs-Math.random()*rotationJitter;
      let replaceAfter=0;
      const repairAt=new Map<string,number>();
      while(!signal.aborted) {
        await sleep(2000,undefined,{signal});
        if(!warmRetry&&deferred.size) {
          const due=symbols().filter(item=>group.desired.has(item.id)&&(deferred.get(item.id)??Infinity)<=Date.now()).slice(0,concurrency);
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
            });
          })().finally(()=>{repair=undefined;});
        }
        const now=Date.now();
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
      stream?.close();
      warmed.clear();
      group.lastTrade=0;
      group.awaitingTrade=true;
      if(!outer.aborted) update('recovering',failure);
      await pumping;
      await Promise.allSettled([polling,warmingOi,repair,warmRetry,replacement]);
      const at=Date.now();
      if(stream) {
        if(deferred.size) await distribute([...deferred.keys()],async id=>{
          const from=skipped.get(id);
          if(from!==undefined&&from<at) await engine.store.gap(exchange,from,at,'Пропуск при догрузке истории после сбоя REST',id);
        }).catch(error=>console.warn(exchange,'запись пропусков:',error));
        const affected=[...selectedMap.keys()].filter(id=>group.desired.has(id));
        gaps??={at:lastTrade||at,ids:affected};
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

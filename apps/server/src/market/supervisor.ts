import {setTimeout as sleep} from 'node:timers/promises';
import {bucket} from '../../../../packages/contracts/src/market.ts';
import type {Instrument,SourceState} from '../../../../packages/contracts/src/market.ts';
import type {Adapter,MarketObservation,Stream} from '../exchanges/adapter.ts';
import {TemporaryRestError} from '../exchanges/rest.ts';
import {eligible} from './universe.ts';
import type {Engine} from './engine.ts';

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
export async function supervise(adapter:Adapter,engine:Engine,outer:AbortSignal,diagnostic?:{cap?:number;symbol?:string}) {
  const exchange=adapter.exchange;
  let delay=1000;
  let gapAt=0;
  let gapReason='Переподключение';
  let active=0;
  let selected=0;
  let watchedIds=new Set<string>();
  const update=(state:SourceState['state'],reason?:string,lastTrade?:number)=>{
    const at=Date.now();
    const readyByRule=state==='live'?engine.readiness(exchange):undefined;
    engine.status(exchange,{state,at,active,selected,ready:readyByRule?.volume??0,reason,readyByRule,
      lagMs:lastTrade?Math.max(0,at-lastTrade):undefined});
  };
  while(!outer.aborted) {
    const controller=new AbortController();
    const signal=AbortSignal.any([outer,controller.signal]);
    let stream:Stream|undefined;
    let pumping:Promise<void>|undefined;
    let wake:NodeJS.Timeout|undefined;
    let polling:Promise<void>|undefined;
    let warmingOi:Promise<void>|undefined;
    let repair:Promise<void>|undefined;
    let warmRetry:Promise<void>|undefined;
    let failure:string|undefined;
    const queue:MarketObservation[]=[];
    const warmed=new Set<string>();
    const selectedMap=new Map<string,Instrument>();
    const loading=new Map<string,MarketObservation[]>();
    const skipped=new Map<string,number>();
    const deferred=new Map<string,number>();
    const temporaryRest=(error:unknown)=>exchange==='binance'&&!signal.aborted&&error instanceof TemporaryRestError;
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
            if(Date.now()-event.receivedAt>maxLag) throw Error('Возросло отставание обработки рынка');
            if(event.kind==='trade') lastTrade=event.eventAt;
            await engine.observe(event);
          }
        }
      })().catch(error=>{failure=String(error);controller.abort();}).finally(()=>{
        pumping=undefined;
        if(queue.length) schedule();
      });
    }
    function observe(event:MarketObservation) {
      if(!selectedMap.has(event.instrumentId)||signal.aborted||deferred.has(event.instrumentId)) return;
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
      if(!engine.settings.value.exchanges.includes(exchange)){
        update('off');
        await sleep(5000,undefined,{signal});
        continue;
      }
      update('connecting');
      async function select(universe:Instrument[]) {
        const workspace=await engine.store.workspace();
        await engine.store.saveInstruments(exchange,universe);
        active=universe.length;
        const settings=engine.settings.value;
        if(!settings.exchanges.includes(exchange)) return {symbols:[],scan:new Set<string>()};
        const filtered=universe.filter(item=>eligible(item,settings)&&(diagnostic?.symbol===undefined||item.symbol===diagnostic.symbol))
          .sort((a,b)=>Number(b.turnover24h)-Number(a.turnover24h));
        const chartOnly=diagnostic?[]:universe.filter(item=>workspace.value.pins.includes(item.id));
        const scanned=diagnostic?.cap===undefined?filtered:filtered.slice(0,diagnostic.cap);
        const scan=new Set(scanned.map(item=>item.id));
        return {symbols:[...new Map([...scanned,...chartOnly].map(item=>[item.id,item])).values()],scan};
      }
      const {symbols,scan}=await select(await adapter.loadUniverse(signal));
      selected=scan.size;
      for(const item of symbols) selectedMap.set(item.id,item);
      for(const id of watchedIds) if(!selectedMap.has(id)) engine.drop(id);
      watchedIds=new Set(selectedMap.keys());
      if(!symbols.length) {
        update('warming','Нет инструментов, прошедших отбор');
        await sleep(refreshMs,undefined,{signal});
        continue;
      }
      let revision=engine.settings.version;
      let workspaceRevision=engine.workspaceRevision;
      update('subscribing',diagnostic?'Ограничение диагностики':undefined);
      stream=adapter.subscribe(symbols.map(x=>x.symbol),observe,signal);
      void stream.done.then(reason=>{failure??=reason;controller.abort();});
      await stream.ready;
      const observedAt=Date.now();
      if(gapAt) {
        await engine.store.gap(exchange,gapAt,observedAt,gapReason);
        gapAt=0;
      }
      update('warming');
      async function warm(item:Instrument,observedAt:number,initial:boolean) {
        if(signal.aborted) return;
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
        if(signal.aborted) return;
        await engine.store.saveBars(item.id,history);
        await engine.seedLive(item.id,history,observedAt);
        if(signal.aborted) return;
        engine.setScanning(item.id,scan.has(item.id));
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
          if(!initial&&warmed.has(item.id)&&scan.has(item.id)) await warmOi(item,before);
        }catch(error){
          failure??=error instanceof Error?error.message:String(error);
          controller.abort();
          throw error;
        }
      });
      await warmBatch(symbols,true);
      const poll=adapter.pollOi;
      polling=poll?.(()=>symbols.filter(x=>scan.has(x.id)&&warmed.has(x.id)).map(x=>x.symbol),observe,signal).catch(error=>{
        if(!signal.aborted) console.warn(exchange,'OI:',error instanceof Error?error.message:String(error));
      });
      const loadOi=adapter.loadOiHistory;
      async function warmOi(item:Instrument,before:number) {
        if(!loadOi||signal.aborted) return;
        try {await engine.mergeOiHistory(item.id,await loadOi(item.symbol,before,85,signal));}
        catch(error) {if(!signal.aborted) console.warn(exchange,'история OI:',error instanceof Error?error.message:String(error));}
      }
      if(loadOi) warmingOi=distribute(symbols.filter(x=>scan.has(x.id)&&warmed.has(x.id)),item=>warmOi(item,observedAt));
      let catalogueRetryAt=0;
      let catalogueIssue:string|undefined;
      const report=()=>update(warmed.size?'live':'warming',catalogueIssue??(deferred.size?
        'Ожидают историю · '+deferred.size:diagnostic?'Ограничение диагностики':undefined),lastTrade);
      report();
      delay=1000;
      let refreshAt=Date.now()+refreshMs;
      const repairAt=new Map<string,number>();
      while(!signal.aborted) {
        await sleep(2000,undefined,{signal});
        if(!engine.settings.value.exchanges.includes(exchange)) break;
        if(!warmRetry&&deferred.size) {
          const due=symbols.filter(item=>(deferred.get(item.id)??Infinity)<=Date.now()).slice(0,concurrency);
          if(due.length) warmRetry=warmBatch(due,false).catch(()=>{}).finally(()=>{warmRetry=undefined;});
        }
        if(!repair) {
          repair=(async ()=>{
            const work=symbols.flatMap(item=>{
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
        if(Date.now()>=catalogueRetryAt&&(engine.settings.version!==revision || engine.workspaceRevision!==workspaceRevision || Date.now()>=refreshAt)) {
          let universe:Instrument[];
          try{universe=await adapter.loadUniverse(signal);}
          catch(error){
            if(!temporaryRest(error)) throw error;
            if(!engine.settings.value.exchanges.includes(exchange)) break;
            catalogueRetryAt=Date.now()+restRetryMs;
            catalogueIssue='Каталог Binance недоступен · '+(error as Error).message;
            report();
            continue;
          }
          const next=await select(universe);
          catalogueIssue=undefined;
          const ids=new Set(next.symbols.map(item=>item.id));
          if(ids.size!==selectedMap.size||[...ids].some(id=>!selectedMap.has(id))) break;
          scan.clear();
          for(const id of next.scan) scan.add(id);
          for(const id of ids) engine.setScanning(id,scan.has(id)&&warmed.has(id));
          selected=scan.size;
          revision=engine.settings.version;
          workspaceRevision=engine.workspaceRevision;
          refreshAt=Date.now()+refreshMs;
        }
        report();
      }
      failure??='Обновление подписок';
    } catch(error) {
      failure??=error instanceof Error?error.message:String(error);
    } finally {
      controller.abort();
      clearTimeout(wake);
      stream?.close();
      await pumping;
      await Promise.allSettled([polling,warmingOi,repair,warmRetry]);
      const at=Date.now();
      if(stream) {
        if(deferred.size) await distribute([...deferred.keys()],async id=>{
          const from=skipped.get(id);
          if(from!==undefined&&from<at) await engine.store.gap(exchange,from,at,'Пропуск при догрузке истории после сбоя REST',id);
        }).catch(error=>console.warn(exchange,'запись пропусков:',error));
        gapAt ||= lastTrade||at;
        gapReason=failure??gapReason;
        engine.reset(exchange,at);
      }
    }
    if(!outer.aborted) {
      update('recovering',failure);
      await sleep(delay+Math.floor(Math.random()*delay/3),undefined,{signal:outer}).catch(()=>{});
      delay=Math.min(delay*2,45_000);
    }
  }
}

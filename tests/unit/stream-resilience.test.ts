import {afterEach,expect,it,vi} from 'vitest';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {DensityService} from '../../apps/server/src/market/density/service.ts';
import {binanceAdapter} from '../../apps/server/src/exchanges/binance/adapter.ts';
import {bybitAdapter} from '../../apps/server/src/exchanges/bybit/adapter.ts';
import {checkMarketHealth,gracefulMarketStop,supervise} from '../../apps/server/src/market/supervisor.ts';
import {createApp} from '../../apps/server/src/api/app.ts';
import type {Adapter,MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Instrument} from '../../packages/contracts/src/market.ts';

vi.mock('node:timers/promises',()=>({
  setTimeout:(ms:number,_:unknown,{signal}:{signal:AbortSignal})=>new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);
    function stop(){clearTimeout(timer);reject(signal.reason);}
    if(signal.aborted) stop(); else signal.addEventListener('abort',stop,{once:true});
  }),
}));
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});

function fixture(){
  const items:Instrument[]=['SOL','OP'].map(base=>({exchange:'binance',symbol:base+'USDT',base,
    id:'binance:usdt-perp:'+base+'USDT',tickSize:'0.01',qtyStep:'1',price:'1',turnover24h:'9000000',updatedAt:Date.now()}));
  const connections:{send:(event:MarketObservation)=>void;close:ReturnType<typeof vi.fn<()=>void>>;setPaused:ReturnType<typeof vi.fn>}[]=[];
  const adapter:Adapter={exchange:'binance',grouping:{size:1,rotationMs:Infinity},loadUniverse:async()=>items,
    loadFunding:async()=>new Map(),loadHistory:async()=>[],subscribe(_symbols,send){
      const ended=Promise.withResolvers<string>();
      const close=vi.fn(()=>ended.resolve('closed'));
      const setPaused=vi.fn();
      connections.push({send,close,setPaused});
      return {ready:Promise.resolve(),done:ended.promise,close,setPaused};
    }};
  const store={workspace:async()=>({value:{pins:[]}}),saveInstruments:vi.fn(),saveBars:vi.fn(),groupGap:vi.fn(),
    activeRules:async()=>[],loadPanels:async()=>({oi:[],liq:[]}),gap:vi.fn(),savePanels:vi.fn(),feed:async()=>[]};
  const engine=new Engine(store as unknown as Store,{version:1,effectiveAt:0,value:structuredClone(profile)},
    {publishBar(){},publishSignal(){},publishStatus(){}});
  const stop=new AbortController();
  function mark(i:number){
    connections[i].send({kind:'mark',instrumentId:items[i].id,eventAt:Date.now(),receivedAt:Date.now(),price:'1'});
  }
  return {engine,adapter,stop,store,connections,items,mark};
}

it('allows independent instruments to progress while keeping order across maintenance',async()=>{
  const {engine,items,store}=fixture();
  const gate=Promise.withResolvers<void>(),other=Promise.withResolvers<void>();
  const order:string[]=[];
  const [a,b]=items.map(item=>item.id);
  const process=vi.spyOn(engine as unknown as {process:(v:MarketObservation)=>Promise<void>},'process');
  process.mockImplementation(async v=>{
    order.push(String(v.eventAt));
    if(v.eventAt===1)await gate.promise;
    if(v.eventAt===3)other.resolve();
  });
  store.savePanels.mockImplementation(async()=>{order.push('save');});
  const mark=(instrumentId:string,eventAt:number)=>engine.observe({kind:'mark',price:'1',instrumentId,eventAt,receivedAt:eventAt});
  const done=Promise.all([mark(a,1),mark(a,2),mark(b,3),engine.maintenance(4,false),mark(b,5)]);
  await other.promise;
  expect(order).toEqual(['1','3']);
  gate.resolve();
  await done;
  expect(order).toEqual(['1','3','2','save','5']);
});

it('spreads high turnover Binance contracts across bounded groups and keeps memberships on re-ranking',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,items}=fixture();
  const contracts=Array.from({length:60},(_,i)=>({...items[0],symbol:'COIN'+i+'USDT',id:'binance:usdt-perp:COIN'+i+'USDT',
    turnover24h:String(90000000-i)}));
  adapter.loadUniverse=async()=>contracts;
  const subscribe=vi.fn(adapter.subscribe);
  const pending=Promise.withResolvers<[]>();
  const history=vi.fn(()=>pending.promise);
  adapter.loadHistory=history;
  const task=supervise({...adapter,subscribe,grouping:binanceAdapter().grouping},engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(1);
    const groups=subscribe.mock.calls.map(([symbols])=>symbols);
    expect(groups.map(g=>g.length)).toEqual([30,30]);
    expect(groups[0]).toContain('COIN0USDT');
    expect(groups[1]).toContain('COIN1USDT');
    expect(new Set(groups.flat()).size).toBe(60);
    expect(history.mock.calls.length).toBeLessThanOrEqual(8);
    pending.resolve([]);
    contracts[0].turnover24h='9000000';
    await vi.advanceTimersByTimeAsync(305000);
    expect(subscribe).toHaveBeenCalledTimes(2);
  }finally{pending.resolve([]);stop.abort();await task;engine.clearOutput();}
});

it('reports a handshake timeout even when ready rejects before the stream end callback',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop}=fixture();
  const log={warn:vi.fn(),error:vi.fn()};
  adapter.subscribe=()=>({ready:Promise.reject(Error('Таймаут открытия WebSocket')),done:new Promise(()=>{}),close(){}});
  const task=supervise(adapter,engine,stop.signal,undefined,log);
  try{
    await vi.advanceTimersByTimeAsync(1);
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({reason:'Таймаут открытия WebSocket'}),expect.any(String));
  }finally{stop.abort();await task;engine.clearOutput();}
});

it('does not fill the entire chart queue with historical OI during initial warmup',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,items}=fixture();
  const group=Array.from({length:60},(_,i)=>({...items[0],symbol:'COIN'+i+'USDT',id:'binance:usdt-perp:COIN'+i+'USDT'}));
  adapter.loadUniverse=async()=>group;
  adapter.grouping!.size=60;
  const first=Promise.withResolvers<[]>();
  const history=vi.fn(()=>first.promise);
  adapter.loadOiHistory=history;
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(10);
    expect(history).toHaveBeenCalledTimes(1);
    first.resolve([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(history).toHaveBeenCalledTimes(60);
  }finally{first.resolve([]);stop.abort();await task;engine.clearOutput();}
});

it('logs and restarts a failed exchange loop, and stops retrying on shutdown',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections}=fixture();
  const log={error:vi.fn(),warn:vi.fn()};
  vi.spyOn(engine,'status').mockImplementationOnce(()=>{throw Error('report failed');});
  const task=supervise(adapter,engine,stop.signal,undefined,log);
  try{
    await vi.advanceTimersByTimeAsync(4999);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({exchange:'binance'}),expect.any(String));
    expect(connections).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);
  }finally{stop.abort();await task;engine.clearOutput();}
  await vi.advanceTimersByTimeAsync(20000);
  expect(connections).toHaveLength(2);
});

it('requires fresh processed market data per enabled venue, not just status updates',async()=>{
  const {engine}=fixture();
  const now=Date.now();
  const app=createApp({origin:'http://localhost',secureCookie:false,ownerHash:'argon2id-v1$'+'0'.repeat(32)+'$'+'0'.repeat(64),
    ready:async()=>checkMarketHealth(engine,now)});
  try{
    const health=async()=>(await app.inject('/health')).statusCode;
    for(const exchange of ['binance','bybit'] as const) {
      engine.status(exchange,{state:'live',at:now,active:1,selected:1,ready:1});
    }
    expect(await health()).toBe(503);
    for(const exchange of ['binance','bybit'] as const) {
      await engine.observe({kind:'mark',price:'1',instrumentId:exchange+':usdt-perp:OPUSDT',eventAt:now,receivedAt:now});
    }
    expect(await health()).toBe(503);
    engine.density=new DensityService({rest:'http://localhost',url:'ws://localhost',native:async()=>[]});
    expect(await health()).toBe(200);
    const diagnostic=vi.spyOn(engine.density,'diagnostic').mockReturnValue({status:'stalled',reportAt:now,waitingMs:61000});
    expect(await health()).toBe(503);
    const config=engine.settings.value.density!;
    engine.settings.value.density={...config,enabled:false};
    expect(await health()).toBe(200);
    engine.settings.value.density=config;
    diagnostic.mockRestore();
    engine.lastStreamAt.bybit=now-60_001;
    expect(await health()).toBe(503);
    engine.settings.value.exchanges=['binance'];
    expect(await health()).toBe(200);
    engine.status('binance',{state:'warming',at:now,active:100,selected:0,ready:0});
    expect(await health()).toBe(200);
    engine.status('binance',{state:'warming',at:now-60001,active:100,selected:0,ready:0});
    expect(await health()).toBe(503);
  }finally{await app.close();engine.clearOutput();}
});

it('keeps subscriptions and the last good catalogue across partial or empty refreshes',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,store,items,connections}=fixture();
  const log={warn:vi.fn(),error:vi.fn()};
  adapter.loadUniverse=vi.fn<Adapter['loadUniverse']>().mockResolvedValueOnce(items).mockResolvedValueOnce([]).mockResolvedValue([items[0]]);
  const task=supervise(adapter,engine,stop.signal,undefined,log);
  try{
    await vi.advanceTimersByTimeAsync(316_000);
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(store.saveInstruments).toHaveBeenCalledTimes(1);
    expect(connections.every(c=>!c.close.mock.calls.length)).toBe(true);
  }finally{stop.abort();await task;engine.clearOutput();}
});

it.each([true,false])('drains only fresh accepted observations on a requested stop (graceful=%s)',async graceful=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items,mark}=fixture();
  const task=supervise(adapter,engine,stop.signal);
  const observe=vi.spyOn(engine,'observe');
  try{
    await vi.advanceTimersByTimeAsync(0);
    const old=Date.now()-21_000;
    connections[0].send({kind:'mark',instrumentId:items[0].id,eventAt:old,receivedAt:old,price:'1'});
    mark(0);mark(1);
    stop.abort(graceful?gracefulMarketStop:Error('Database lease lost'));
    mark(0);
    await task;
    expect(observe.mock.calls.map(([event])=>event.instrumentId).sort()).toEqual(graceful?items.map(item=>item.id).sort():[]);
    if(graceful)expect(engine.metrics.snapshot().binance.queue).toMatchObject({dropped:1,depth:0});
  }finally{stop.abort();await task;engine.clearOutput();}
});

it.each(['binance','bybit'] as const)('keeps %s live through a stale replacement and three scheduled rotations',async exchange=>{
  vi.useFakeTimers();
  vi.spyOn(Math,'random').mockReturnValue(0);
  const {engine,adapter,stop,connections,items,store}=fixture();
  const grouping=(exchange==='binance'?binanceAdapter():bybitAdapter()).grouping!;
  const item={...items[0],exchange,id:exchange+':usdt-perp:SOLUSDT'};
  const observed:string[]=[];
  vi.spyOn(engine,'observe').mockImplementation(async event=>{
    if(event.kind==='trade')observed.push(event.tradeId);
    return true;
  });
  const task=supervise({...adapter,exchange,grouping,loadUniverse:async()=>[item]},engine,stop.signal);
  const send=(i:number,tradeId:string,lag=0)=>connections[i].send({kind:'trade',instrumentId:item.id,
    receivedAt:Date.now(),eventAt:Date.now()-lag,price:'1',qtyBase:'1',quoteTurnover:'1',
    source:exchange==='binance'?'aggTrade':'publicTrade',quality:'complete',tradeId});
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(connections).toHaveLength(1);
    let active=0;
    for(let day=1;day<=3;day++){
      // Jump the wall clock past the rotation deadline, then run a supervisor tick.
      vi.setSystemTime(Date.now()+grouping.rotationMs);
      await vi.advanceTimersByTimeAsync(2000);
      if(day===1){
        send(1,'stale',21000);
        await vi.advanceTimersByTimeAsync(20001);
        expect(connections[1].close).toHaveBeenCalled();
        expect(connections[0].close).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(16000);
      }
      const candidate=day+1;
      expect(connections).toHaveLength(candidate+1);
      send(active,'before'+day);
      send(candidate,'switch'+day);
      await vi.advanceTimersByTimeAsync(100);
      expect(connections[active].close).toHaveBeenCalledOnce();
      send(active,'obsolete');
      send(candidate,'after'+day);
      await vi.advanceTimersByTimeAsync(100);
      active=candidate;
    }
    expect(observed).toEqual([1,2,3].flatMap(n=>['before'+n,'switch'+n,'after'+n]));
    expect(store.groupGap).toHaveBeenCalledTimes(3);
    expect(store.saveBars).toHaveBeenCalledTimes(1);
    expect(engine.metrics.snapshot()[exchange].queue).toMatchObject({dropped:0,depth:0});
  }finally{stop.abort();await task;engine.clearOutput();}
});

it('processes the last received trade before resetting a disconnected socket',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items,store}=fixture();
  const task=supervise(adapter,engine,stop.signal);
  const observe=vi.spyOn(engine,'observe'),reset=vi.spyOn(engine,'reset');
  try{
    await vi.advanceTimersByTimeAsync(0);
    const at=Date.now()-50;
    connections[0].send({kind:'trade',instrumentId:items[0].id,eventAt:at,receivedAt:Date.now(),
      price:'1',qtyBase:'1',quoteTurnover:'1',source:'aggTrade',quality:'complete',tradeId:'last'});
    connections[0].close();
    await vi.advanceTimersByTimeAsync(0);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe.mock.invocationCallOrder[0]).toBeLessThan(reset.mock.invocationCallOrder[0]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.groupGap).toHaveBeenCalledWith('binance',at,expect.any(Number),expect.any(String),[items[0].id]);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(engine.metrics.snapshot().binance.queue).toMatchObject({depth:0,dropped:0});
  }finally{stop.abort();await task;engine.clearOutput();}
});

it('finishes the current batch and the next one after a socket disconnects mid-write',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,mark}=fixture();
  const gate=Promise.withResolvers<boolean>();
  const observe=vi.spyOn(engine,'observe').mockResolvedValue(true).mockReturnValueOnce(gate.promise);
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    for(let i=0;i<300;i++)mark(0);
    await vi.advanceTimersByTimeAsync(75);
    expect(observe).toHaveBeenCalledTimes(1);
    connections[0].close();
    await vi.advanceTimersByTimeAsync(0);
    gate.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(observe).toHaveBeenCalledTimes(300);
  }finally{gate.resolve(true);stop.abort();await task;engine.clearOutput();}
});

it('backs off after repeated post-warmup failures until a full stable minute',async()=>{
  vi.useFakeTimers();
  vi.spyOn(Math,'random').mockReturnValue(0);
  const {engine,adapter,stop,connections,items}=fixture();
  adapter.loadUniverse=async()=>[items[0]];
  const task=supervise(adapter,engine,stop.signal);
  try {
    await vi.advanceTimersByTimeAsync(0);
    for(const delay of [1000,2000,4000]){
      const count=connections.length;
      connections.at(-1)!.close();
      await vi.advanceTimersByTimeAsync(delay-1);
      expect(connections).toHaveLength(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(connections).toHaveLength(count+1);
    }
    connections.at(-1)!.send({kind:'trade',instrumentId:items[0].id,eventAt:Date.now(),receivedAt:Date.now(),
      price:'1',qtyBase:'1',quoteTurnover:'1',source:'aggTrade',quality:'complete',tradeId:'1'});
    await vi.advanceTimersByTimeAsync(62_000);
    connections.at(-1)!.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(connections).toHaveLength(5);
  }finally{stop.abort();await task;engine.clearOutput();}
});

it('orders BTC changes on their own venue without blocking the other venue',async()=>{
  const {engine,items}=fixture();
  const gate=Promise.withResolvers<void>(),other=Promise.withResolvers<void>();
  const order:number[]=[];
  vi.spyOn(engine as unknown as {process:(v:MarketObservation)=>Promise<void>},'process').mockImplementation(async v=>{
    order.push(v.eventAt);
    if(v.eventAt===1)await gate.promise;
    if(v.eventAt===4)other.resolve();
  });
  const trade=(instrumentId:string,eventAt:number)=>engine.observe({kind:'trade',instrumentId,eventAt,receivedAt:eventAt,
    price:'1',qtyBase:'1',quoteTurnover:'1',source:'aggTrade',quality:'complete',tradeId:String(eventAt)});
  const done=Promise.all([trade(items[0].id,1),trade('binance:usdt-perp:BTCUSDT',2),
    trade(items[1].id,3),trade('bybit:usdt-perp:BTCUSDT',4)]);
  await other.promise;
  expect(order).toEqual([1,4]);
  gate.resolve();
  await done;
  expect(order).toEqual([1,4,2,3]);
});

it('preserves same-minute liquidation updates during a live snapshot',async()=>{
  const {engine,items,store}=fixture(),instrumentId=items[0].id;
  engine.seed(instrumentId,[],0);
  engine.setScanning(instrumentId,false);
  const gate=Promise.withResolvers<void>();
  const send=(time:number)=>engine.observe({kind:'liquidation',instrumentId,eventAt:time,receivedAt:time,
    point:{time,long:'1',short:'0'}});
  await send(60001);
  store.savePanels.mockReturnValueOnce(gate.promise);
  const first=engine.maintenance(60001,true);
  await send(60002);
  gate.resolve();
  await first;
  await engine.maintenance(60003,true);
  expect(store.savePanels.mock.calls.map(([,liq])=>liq.get(instrumentId+'|60000').long)).toEqual(['1','2']);
});

it('evaluates a watched trade once while its history is pending and during a REST outage',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items}=fixture();
  const gate=Promise.withResolvers<[]>();
  const observe=vi.fn(async()=>{});
  engine.priceAlerts={observe,revision:0,watches:()=>true,instrumentIds:()=>items.map(i=>i.id),reset(){}} as unknown as Engine['priceAlerts'];
  adapter.loadHistory=async symbol=>{
    if(symbol===items[1].symbol)throw Error('offline');
    return gate.promise;
  };
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(1);
    for(const i of [0,1])connections[i].send({kind:'trade',instrumentId:items[i].id,eventAt:Date.now(),receivedAt:Date.now(),
      price:'1',qtyBase:'1',quoteTurnover:'1',source:'aggTrade',quality:'complete',tradeId:'1'});
    expect(observe).toHaveBeenCalledTimes(2);
    gate.resolve([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(observe).toHaveBeenCalledTimes(2);
    expect(engine.metrics.snapshot().binance.queue.dropped).toBe(1);
  }finally{gate.resolve([]);stop.abort();await task;engine.clearOutput();}
});

it('falls back to ordered processing when the early price queue fills, resetting on a real missing trade',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items}=fixture(),id=items[0].id;
  const seen:string[]=[];
  engine.priceAlerts={revision:1,watches:(s:string)=>s===id,instrumentIds:()=>[id],
    observe:async(event:{tradeId:string})=>{seen.push(event.tradeId);},
    reset:(ids:string[])=>{if(ids.includes(id))seen.push('gap');}} as unknown as Engine['priceAlerts'];
  const early=vi.spyOn(engine,'observePriceEarly').mockReturnValueOnce(false);
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    for(const n of [1,2,3]){
      const at=Date.now()-(n===1?21_000:0);
      connections[0].send({kind:'trade',instrumentId:id,receivedAt:at,eventAt:at,price:'1',qtyBase:'1',
        quoteTurnover:'1',source:'aggTrade',quality:'complete',tradeId:String(n)});
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(early).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(['gap','2','3']);
  }finally{stop.abort();await task;engine.clearOutput();}
});

it('checks watched trades during a blocked calculation and preserves their baseline after eviction',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items,mark}=fixture();
  const id=items[0].id,gate=Promise.withResolvers<boolean>();
  const seen:string[]=[],resets:string[][]=[];
  engine.priceAlerts={revision:1,watches:(s:string)=>s===id,instrumentIds:()=>[id],
    observe:async(event:{tradeId:string})=>{seen.push(event.tradeId);},
    reset:(ids:string[])=>{if(ids.includes(id))resets.push(ids);}} as unknown as Engine['priceAlerts'];
  vi.spyOn(engine,'observe').mockReturnValueOnce(gate.promise);
  const task=supervise(adapter,engine,stop.signal);
  const send=(n:number)=>connections[0].send({kind:'trade',instrumentId:id,receivedAt:Date.now(),
    eventAt:Date.now()-10+n,price:String(99+n),qtyBase:'1',quoteTurnover:'1',source:'aggTrade',
    quality:'complete',tradeId:String(n)});
  try{
    await vi.advanceTimersByTimeAsync(0);
    mark(0);
    await vi.advanceTimersByTimeAsync(80);
    send(2);send(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(seen).toEqual(['1','2']);
    for(let i=0;i<29_998;i++)mark(0);
    gate.resolve(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(engine.metrics.snapshot().binance.queue).toMatchObject({dropped:1,depth:0});
    expect(seen).toEqual(['1','2']);
    expect(resets).toHaveLength(0);
    connections[0].close();
    await vi.advanceTimersByTimeAsync(1);
    expect(resets).toHaveLength(1);
  }finally{gate.resolve(true);stop.abort();await task;engine.clearOutput();}
},15000);

it.each(['binance','bybit'] as const)('keeps fresh %s trades across a ten second history load',async exchange=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items,store}=fixture();
  const item={...items[0],exchange,id:exchange+':usdt-perp:SOLUSDT'};
  const gate=Promise.withResolvers<[]>(),observe=vi.spyOn(engine,'observe').mockResolvedValue(true);
  const task=supervise({...adapter,exchange,loadUniverse:async()=>[item],loadHistory:()=>gate.promise},engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    connections[0].send({kind:'trade',instrumentId:item.id,eventAt:Date.now(),receivedAt:Date.now(),
      price:'1',qtyBase:'1',quoteTurnover:'1',source:exchange==='binance'?'aggTrade':'publicTrade',quality:'complete',tradeId:'warm'});
    await vi.advanceTimersByTimeAsync(10000);
    gate.resolve([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(observe).toHaveBeenCalledOnce();
    expect(store.gap).not.toHaveBeenCalled();
    expect(engine.metrics.snapshot()[exchange].queue).toMatchObject({dropped:0,depth:0});
  }finally{gate.resolve([]);stop.abort();await task;engine.clearOutput();}
});

it('requests only recent candles when the older prefix is contiguous and authoritative',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,items,store}=fixture();
  const bar={open:'1',high:'1',low:'1',close:'1',turnover:'1',quality:'complete' as const,revision:0,final:true};
  const bars=(end:number,count:number)=>Array.from({length:count},(_,i)=>({...bar,openAt:end-180000*(count-i)}));
  Object.assign(store,{bars:async(id:string,before:number,count:number)=>{
    const rows=bars(before,count);
    if(id===items[1].id)rows[0].openAt-=180000;
    return rows;
  }});
  const history=vi.fn<Adapter['loadHistory']>(async(_symbol,before,count)=>bars(before,count));
  const seed=vi.spyOn(engine,'seedLive');
  const task=supervise({...adapter,loadHistory:history},engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(1);
    expect(history.mock.calls.map(([symbol,,count])=>[symbol,count])).toEqual([['SOLUSDT',99],['OPUSDT',200]]);
    expect(store.saveBars.mock.calls.map(([,rows])=>rows.length)).toEqual([99,200]);
    for(const [,rows,at] of seed.mock.calls)expect(rows).toEqual(bars(Math.floor(at/180000)*180000,200));
    expect(seed).toHaveBeenCalledTimes(2);
  }finally{stop.abort();await task;engine.clearOutput();}
});

it('retries one broken history without restarting the healthy subscription',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,store,connections,items}=fixture();
  adapter.grouping!.size=2;
  let fail=true;
  adapter.loadHistory=async symbol=>{
    if(symbol===items[0].symbol&&fail){fail=false;throw Error('invalid history');}
    return [];
  };
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(1);
    expect(store.saveBars).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(17000);
    expect(store.saveBars).toHaveBeenCalledTimes(2);
    expect(connections).toHaveLength(1);
    expect(connections[0].close).not.toHaveBeenCalled();
  }finally{stop.abort();await task;engine.clearOutput();}
});

it('pauses and resumes just the congested socket before reaching capacity',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,mark}=fixture();
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    for(let i=0;i<22500;i++)mark(0);
    expect(connections[0].setPaused).toHaveBeenCalledWith(true);
    expect(engine.metrics.snapshot().binance.queue.depth).toBe(22500);
    await vi.advanceTimersByTimeAsync(2000);
    expect(connections[0].setPaused).toHaveBeenLastCalledWith(false);
    expect(connections[1].setPaused).not.toHaveBeenCalledWith(true);
    expect(engine.metrics.snapshot().binance.queue).toMatchObject({dropped:0,depth:0});
  }finally{stop.abort();await task;engine.clearOutput();}
},15000);

it.each(['btc','trace'])('keeps the %s ordering barrier across symbols on one socket',async mode=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items}=fixture();
  const gate=Promise.withResolvers<boolean>(),seen:string[]=[];
  if(mode==='btc')Object.assign(items[1],{id:'binance:usdt-perp:BTCUSDT',base:'BTC',symbol:'BTCUSDT'});
  if(mode==='trace')engine.trace={write:vi.fn()} as unknown as Engine['trace'];
  vi.spyOn(engine,'observe').mockImplementation(async event=>{
    if(event.kind!=='trade')return true;
    seen.push(event.tradeId);
    return event.tradeId==='1'?gate.promise:true;
  });
  const task=supervise({...adapter,grouping:{size:2,rotationMs:Infinity}},engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    for(const [index,symbol] of [0,1,0].entries()){
      connections[0].send({kind:'trade',instrumentId:items[symbol].id,eventAt:Date.now(),receivedAt:Date.now(),
        price:'1',qtyBase:'1',quoteTurnover:'1',source:'aggTrade',quality:'complete',tradeId:String(index+1)});
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(seen).toEqual(['1']);
    gate.resolve(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(seen).toEqual(['1','2','3']);
  }finally{gate.resolve(true);stop.abort();await task;engine.clearOutput();}
});

it('processes another symbol on the same socket before a stalled write ages out the batch',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items,store}=fixture();
  const gate=Promise.withResolvers<boolean>(),seen:string[]=[];
  vi.spyOn(engine,'observe').mockImplementation(async event=>{
    if(event.kind!=='mark')return true;
    seen.push(event.price);
    return event.price==='1'?gate.promise:true;
  });
  const task=supervise({...adapter,grouping:{size:2,rotationMs:Infinity}},engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    for(const [i,price] of [[0,'1'],[0,'2'],[1,'3'],[1,'4']] as const){
      connections[0].send({kind:'mark',instrumentId:items[i].id,eventAt:Date.now(),receivedAt:Date.now(),price});
    }
    await vi.advanceTimersByTimeAsync(21_000);
    expect(seen).toEqual(['1','3','4']);
    gate.resolve(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(engine.metrics.snapshot().binance.queue).toMatchObject({dropped:1,depth:0});
    expect(store.groupGap).toHaveBeenCalledWith('binance',expect.any(Number),expect.any(Number),
      expect.any(String),[items[0].id]);
  }finally{gate.resolve(true);stop.abort();await task;engine.clearOutput();}
});

it('keeps both sockets processing without loss during a blocked live panel write',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,store,connections,mark}=fixture();
  const task=supervise(adapter,engine,stop.signal);
  const gate=Promise.withResolvers<void>();
  try {
    await vi.advanceTimersByTimeAsync(0);
    store.savePanels.mockReturnValueOnce(gate.promise);
    const write=engine.maintenance(Date.now(),true);
    for(let i=0;i<2;i++){mark(i);mark(i);}
    await vi.advanceTimersByTimeAsync(21_000);
    gate.resolve();
    await write;
    await vi.advanceTimersByTimeAsync(2000);
    expect(connections).toHaveLength(2);
    expect(store.groupGap).not.toHaveBeenCalled();
    expect(engine.metrics.snapshot().binance.queue).toMatchObject({dropped:0,depth:0});
    mark(0);mark(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(connections.every(c=>!c.close.mock.calls.length)).toBe(true);
  } finally {gate.resolve();stop.abort();await task;engine.clearOutput();}
});

it.each([10,512])('keeps overflow local to the warming symbol with %i events in a full group',async count=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items,mark,store}=fixture();
  const gate=Promise.withResolvers<[]>();
  const task=supervise({...adapter,grouping:{size:2,rotationMs:Infinity},
    loadHistory:async symbol=>symbol===items[1].symbol?gate.promise:[]},engine,stop.signal);
  const seen:string[]=[];
  vi.spyOn(engine,'observe').mockImplementation(async event=>{
    if(event.instrumentId===items[1].id&&event.kind==='mark')seen.push(event.price);
    return true;
  });
  try{
    await vi.advanceTimersByTimeAsync(0);
    for(let i=0;i<30_000-count;i++)mark(0);
    for(let i=1;i<=count+1;i++)connections[0].send({kind:'mark',instrumentId:items[1].id,
      eventAt:Date.now(),receivedAt:Date.now(),price:String(i)});
    expect(engine.metrics.snapshot().binance.queue).toMatchObject({dropped:1,depth:30_000});
    gate.resolve([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(seen).toEqual(Array.from({length:count},(_,i)=>String(i+2)));
    expect(engine.metrics.snapshot().binance.queue).toMatchObject({dropped:1,depth:0});
    expect(store.groupGap).not.toHaveBeenCalled();
    expect(store.gap).toHaveBeenCalledTimes(1);
    expect(store.gap.mock.calls[0].at(-1)).toBe(items[1].id);
  }finally{gate.resolve([]);stop.abort();await task;engine.clearOutput();}
},15000);

it('bounds a single overflowing group without another REST warmup',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,mark,store}=fixture();
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    for(let i=0;i<30_001;i++) mark(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(connections).toHaveLength(2);
    expect(store.saveBars).toHaveBeenCalledTimes(2);
    expect(engine.metrics.snapshot().binance.queue).toMatchObject({peak:30_000,dropped:1,depth:0});
    expect(store.groupGap).toHaveBeenCalledTimes(1);
  }finally{stop.abort();await task;engine.clearOutput();}
},15000);

it('drains a wrapped queue in order while the overload report is blocked for 21 seconds',async()=>{
  vi.useFakeTimers();
  const {engine,adapter,stop,connections,items,store}=fixture();
  const gate=Promise.withResolvers<void>();
  store.groupGap.mockReturnValueOnce(gate.promise);
  const seen:number[]=[];
  vi.spyOn(engine,'observe').mockImplementation(async event=>{
    if(event.kind==='mark')seen.push(Number(event.price));
    return true;
  });
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    for(let i=0;i<30_003;i++)connections[0].send({kind:'mark',instrumentId:items[0].id,
      eventAt:Date.now(),receivedAt:Date.now(),price:String(i)});
    await vi.advanceTimersByTimeAsync(21_000);
    expect(seen).toHaveLength(30_000);
    expect(seen.every((price,i)=>price===i+3)).toBe(true);
    expect(store.groupGap).toHaveBeenCalledTimes(1);
    expect(engine.metrics.snapshot().binance.queue).toMatchObject({dropped:3,depth:0});
  }finally{gate.resolve();stop.abort();await task;engine.clearOutput();}
},15000);

it('keeps processing new OI after 20000 distinct pending samples',async()=>{
  const {engine,items}=fixture(),id=items[0].id;
  engine.seed(id,[],0);
  engine.setScanning(id,false);
  for(let time=1;time<=20_001;time++){
    await engine.observe({kind:'oi',instrumentId:id,eventAt:time,receivedAt:time,point:{time,base:'1',mark:null,markAt:null}});
  }
  expect(engine.metrics.snapshot().binance).toMatchObject({droppedPanels:{oi:1,liq:0}});
},10000);

it('keeps liquidation bucket updates at capacity and evicts only for a new key',async()=>{
  const {engine,store}=fixture();
  const send=(instrumentId:string,time:number)=>engine.observe({kind:'liquidation',instrumentId,eventAt:time,receivedAt:time,
    point:{time,long:'1',short:'0'}});
  for(let i=0;i<100;i++){
    const id='binance:usdt-perp:L'+i+'USDT';
    engine.seed(id,[],0);
    engine.setScanning(id,false);
    for(let minute=0;minute<200;minute++) await send(id,minute*60_000);
  }
  const last='binance:usdt-perp:L99USDT';
  await send(last,199*60_000+1);
  expect(engine.metrics.snapshot().binance.droppedPanels.liq).toBe(0);
  await send(last,200*60_000);
  expect(engine.metrics.snapshot().binance.droppedPanels.liq).toBe(1);
  store.savePanels.mockImplementationOnce(async(_oi,liq)=>{
    expect(liq.size).toBe(20_000);
    expect(liq.get(last+'|'+199*60_000).long).toBe('2');
    expect(liq.get(last+'|'+200*60_000).long).toBe('1');
  });
  await engine.maintenance(Date.now(),false);
},15000);

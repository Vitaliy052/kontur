import {expect,it,vi} from 'vitest';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Instrument,SourceState} from '../../packages/contracts/src/market.ts';
import type {Adapter,MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';
import {TemporaryRestError} from '../../apps/server/src/exchanges/rest.ts';
import type {Engine} from '../../apps/server/src/market/engine.ts';
import {supervise} from '../../apps/server/src/market/supervisor.ts';
import {RuleState} from '../../apps/server/src/market/rule-state.ts';

vi.mock('node:timers/promises',()=>({
  setTimeout:(ms:number,_value:undefined,{signal}:{signal:AbortSignal})=>new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);
    function stop(){clearTimeout(timer);reject(signal.reason);}
    if(signal.aborted) stop();
    else signal.addEventListener('abort',stop,{once:true});
  }),
}));

it('marks liquidation coverage incomplete when a replacement connection becomes active',async()=>{
  vi.useFakeTimers();
  const stop=new AbortController(),at=Date.now();
  const item:Instrument={id:'binance:usdt-perp:SOLUSDT',exchange:'binance',symbol:'SOLUSDT',base:'SOL',
    tickSize:'0.01',qtyStep:'1',price:'1',turnover24h:'9000000',updatedAt:at};
  const settings=structuredClone(profile);
  Object.assign(settings.liq,{minimum:'15000',oiPercent:'0',rangePercent:'0'});
  const rules=new RuleState(at-3600000);
  rules.consume({kind:'liquidation',instrumentId:item.id,eventAt:at,receivedAt:at,point:{time:at,long:'15000',short:'0'}},settings);
  const connections:{deliver:(event:MarketObservation)=>void;close():void}[]=[];
  const adapter:Adapter={exchange:'binance',grouping:{size:1,rotationMs:1000},loadUniverse:async()=>[item],
    loadHistory:async()=>[],loadFunding:async()=>new Map(),subscribe(_symbols,deliver){
      let finish!:(reason:string)=>void;
      const done=new Promise<string>(resolve=>{finish=resolve;});
      const close=()=>finish('closed');connections.push({deliver,close});
      return {ready:Promise.resolve(),done,close};
    }};
  const gaps:unknown[][]=[];
  const statuses:SourceState[]=[];
  const engine={settings:{version:1,value:settings},workspaceRevision:1,
    readiness:()=>({liq:Number(rules.ready('liq',settings))}),status:(_exchange:string,status:SourceState)=>statuses.push(status),
    metrics:{queue(){}},drop(){},observe:async(event:MarketObservation)=>rules.consume(event,settings),seedLive:async()=>{},
    setScanning(){},announceSeed(){},repairRange:()=>null,reset(){},
    resetLiquidations:async(_exchange:string,time:number)=>rules.resetLiquidations(time),
    store:{workspace:async()=>({value:{pins:[]}}),saveInstruments:async()=>{},saveBars:async()=>{},
      groupGap:async(...args:unknown[])=>{gaps.push(args);}},
  } as unknown as Engine;
  const task=supervise(adapter,engine,stop.signal);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)?.readyByRule?.liq).toBe(1);
    await vi.advanceTimersByTimeAsync(2100);
    connections[1].deliver({kind:'liquidation',instrumentId:item.id,eventAt:Date.now(),receivedAt:Date.now(),
      point:{time:Date.now(),long:'15000',short:'0'}});
    connections[1].deliver({kind:'trade',instrumentId:item.id,eventAt:Date.now(),receivedAt:Date.now(),tradeId:'switch',
      source:'aggTrade',quality:'complete',price:'1',qtyBase:'1',quoteTurnover:'1'});
    await vi.advanceTimersByTimeAsync(2000);
    expect(statuses.at(-1)?.readyByRule?.liq).toBe(0);
    expect(gaps).toContainEqual(['binance',expect.any(Number),expect.any(Number),
      'Смена потока: неполное покрытие ликвидаций',[item.id]]);
  }finally{stop.abort();await task;vi.useRealTimers();}
});

it('warms newly subscribed instruments even if recording the handover gap temporarily fails',async()=>{
  vi.useFakeTimers();
  const stop=new AbortController(),at=Date.now();
  const instruments:Instrument[]=['SOLUSDT','OPUSDT'].map(symbol=>({id:'binance:usdt-perp:'+symbol,
    exchange:'binance',symbol,base:symbol.slice(0,-4),tickSize:'0.01',qtyStep:'1',price:'1',turnover24h:'9000000',updatedAt:at}));
  const [existing,added]=instruments;
  let includeAdded=false;
  const connections:{deliver:(event:MarketObservation)=>void;symbols:string[]}[]=[];
  const adapter:Adapter={exchange:'binance',grouping:{size:2,rotationMs:Infinity},
    loadUniverse:async()=>includeAdded?instruments:[existing],loadHistory:async()=>[],loadFunding:async()=>new Map(),
    subscribe(symbols,deliver){
      let finish!:(reason:string)=>void;
      const done=new Promise<string>(resolve=>{finish=resolve;});
      connections.push({deliver,symbols});
      return {ready:Promise.resolve(),done,close:()=>finish('closed')};
    }};
  const statuses:SourceState[]=[],observed:MarketObservation[]=[];
  const engine={settings:{version:1,value:profile},workspaceRevision:1,
    readiness:()=>({volume:0}),status:(_exchange:string,status:SourceState)=>statuses.push(status),
    metrics:{queue(){}},drop(){},observe:async(event:MarketObservation)=>{observed.push(event);},seedLive:async()=>{},
    setScanning(){},announceSeed(){},repairRange:()=>null,reset(){},resetLiquidations:async()=>{},
    store:{workspace:async()=>({value:{pins:[]}}),saveInstruments:async()=>{},saveBars:async()=>{},
      groupGap:async()=>{throw Error('Temporary gap INSERT failure');}},
  } as unknown as Engine;
  const task=supervise(adapter,engine,stop.signal);
  try {
    await vi.advanceTimersByTimeAsync(0);
    includeAdded=true;engine.settings={...engine.settings,version:2};
    await vi.advanceTimersByTimeAsync(2100);
    expect(connections[1].symbols).toEqual([existing.symbol,added.symbol]);
    connections[1].deliver({kind:'trade',instrumentId:added.id,eventAt:Date.now(),receivedAt:Date.now(),tradeId:'new',
      source:'aggTrade',quality:'complete',price:'1',qtyBase:'1',quoteTurnover:'1'});
    await vi.advanceTimersByTimeAsync(2000);
    expect(statuses.at(-1)?.unavailableIds).toEqual([]);
    expect(observed).toContainEqual(expect.objectContaining({instrumentId:added.id,tradeId:'new'}));
  }finally{stop.abort();await task;vi.useRealTimers();}
});

it('keeps Binance trades live through a failed history request and catalogue refresh',async()=>{
  vi.useFakeTimers();
  const stop=new AbortController();
  const now=Date.now();
  const instruments:Instrument[]=['SOLUSDT','OPUSDT'].map(symbol=>({id:'binance:usdt-perp:'+symbol,
    exchange:'binance',symbol,base:symbol.slice(0,-4),tickSize:'0.01',qtyStep:'1',price:'1',turnover24h:'9000000',updatedAt:now}));
  const [healthy,delayed]=instruments;
  const catalogue=vi.fn<Adapter['loadUniverse']>().mockResolvedValue(instruments)
    .mockResolvedValueOnce(instruments).mockRejectedValueOnce(new TemporaryRestError('REST /fapi/v1/exchangeInfo · ETIMEDOUT'));
  let failed=false;
  const history=vi.fn<Adapter['loadHistory']>(async symbol=>{
    if(symbol===delayed.symbol&&!failed) {failed=true;throw new TemporaryRestError('REST /fapi/v1/klines · ETIMEDOUT');}
    return [];
  });
  let deliver:(event:MarketObservation)=>void=()=>{};
  const close=vi.fn();
  const subscribe=vi.fn<Adapter['subscribe']>((_symbols,observe)=>{
    deliver=observe;
    return {ready:Promise.resolve(),done:new Promise(()=>{}),close};
  });
  const adapter:Adapter={exchange:'binance',loadUniverse:catalogue,loadHistory:history,subscribe,loadFunding:async()=>new Map()};
  const statuses:SourceState[]=[];
  const observe=vi.fn();
  const seedLive=vi.fn();
  const engine={
    settings:{version:1,value:profile},workspaceRevision:1,
    readiness:()=>({volume:0}),status:(_exchange:string,status:SourceState)=>statuses.push(status),
    metrics:{queue:vi.fn()},drop:vi.fn(),observe,seedLive,setScanning:vi.fn(),announceSeed:vi.fn(),repairRange:()=>null,reset:vi.fn(),
    store:{workspace:async()=>({value:{pins:[]}}),saveInstruments:vi.fn(),saveBars:vi.fn(),gap:vi.fn()},
  } as unknown as Engine;
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toMatchObject({state:'live',reason:'Ожидают историю · 1'});
    expect(seedLive.mock.calls.map(([id])=>id)).toEqual([healthy.id]);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(seedLive.mock.calls.map(([id])=>id)).toEqual([healthy.id,delayed.id]);
    await vi.advanceTimersByTimeAsync(284_000);
    expect(statuses.at(-1)).toMatchObject({state:'live',reason:expect.stringContaining('Каталог Binance недоступен')});
    deliver({kind:'trade',instrumentId:healthy.id,eventAt:Date.now(),receivedAt:Date.now(),tradeId:'1',
      source:'aggTrade',quality:'complete',price:'1',qtyBase:'1',quoteTurnover:'1'});
    await vi.advanceTimersByTimeAsync(100);
    expect(observe).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(statuses.at(-1)).toMatchObject({state:'live',reason:undefined});
    expect(subscribe).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    expect(statuses.some(status=>status.state==='recovering')).toBe(false);
  }finally{
    stop.abort();
    await task;
    vi.useRealTimers();
  }
});

it('recovers only the failed group while its healthy neighbour keeps processing trades',async()=>{
  vi.useFakeTimers();
  const stop=new AbortController();
  const instruments:Instrument[]=['SOLUSDT','OPUSDT'].map(symbol=>({id:'binance:usdt-perp:'+symbol,
    exchange:'binance',symbol,base:symbol.slice(0,-4),tickSize:'0.01',qtyStep:'1',price:'1',turnover24h:'9000000',updatedAt:Date.now()}));
  const [healthy,failed]=instruments;
  const connections=new Map<string,{deliver:(event:MarketObservation)=>void;fail:(reason:string)=>void}>();
  const subscribe=vi.fn<Adapter['subscribe']>(([symbol],deliver)=>{
    let fail!:(reason:string)=>void;
    const done=new Promise<string>(resolve=>{fail=resolve;});
    connections.set(symbol,{deliver,fail});
    return {ready:Promise.resolve(),done,close:()=>fail('closed')};
  });
  const adapter:Adapter={exchange:'binance',grouping:{size:1,rotationMs:Infinity},loadUniverse:async()=>instruments,
    loadHistory:async()=>[],subscribe,loadFunding:async()=>new Map()};
  const statuses:SourceState[]=[];
  const observe=vi.fn();
  const reset=vi.fn();
  const groupGap=vi.fn();
  const engine={
    settings:{version:1,value:profile},workspaceRevision:1,
    readiness:()=>({volume:0}),status:(_exchange:string,status:SourceState)=>statuses.push(status),
    metrics:{queue:vi.fn()},drop:vi.fn(),observe,seedLive:vi.fn(),setScanning:vi.fn(),announceSeed:vi.fn(),repairRange:()=>null,reset,
    store:{workspace:async()=>({value:{pins:[]}}),saveInstruments:vi.fn(),saveBars:vi.fn(),gap:vi.fn(),groupGap},
  } as unknown as Engine;
  const task=supervise(adapter,engine,stop.signal);
  try{
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)?.unavailableIds).toEqual([]);
    const healthySocket=connections.get(healthy.symbol)!;
    connections.get(failed.symbol)!.fail('Разрыв WS 1006');
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toMatchObject({state:'live',unavailableIds:[failed.id]});
    expect(reset).toHaveBeenCalledExactlyOnceWith('binance',expect.any(Number),[failed.id]);
    healthySocket.deliver({kind:'trade',instrumentId:healthy.id,eventAt:Date.now(),receivedAt:Date.now(),tradeId:'1',
      source:'aggTrade',quality:'complete',price:'1',qtyBase:'1',quoteTurnover:'1'});
    await vi.advanceTimersByTimeAsync(100);
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({instrumentId:healthy.id,tradeId:'1'}),expect.any(Number));
    await vi.advanceTimersByTimeAsync(2000);
    expect(connections.get(healthy.symbol)).toBe(healthySocket);
    expect(subscribe.mock.calls.map(([symbols])=>symbols)).toEqual([[healthy.symbol],[failed.symbol],[failed.symbol]]);
    expect(groupGap).toHaveBeenCalledExactlyOnceWith('binance',expect.any(Number),expect.any(Number),'Разрыв WS 1006',[failed.id]);
    expect(statuses.at(-1)?.unavailableIds).toEqual([failed.id]);
    connections.get(failed.symbol)!.deliver({kind:'trade',instrumentId:failed.id,eventAt:Date.now(),receivedAt:Date.now(),tradeId:'1',
      source:'aggTrade',quality:'complete',price:'1',qtyBase:'1',quoteTurnover:'1'});
    await vi.advanceTimersByTimeAsync(100);
    expect(statuses.at(-1)?.unavailableIds).toEqual([]);
  }finally{
    stop.abort();
    await task;
    vi.useRealTimers();
  }
});

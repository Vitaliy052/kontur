import {expect,it,vi} from 'vitest';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Instrument,SourceState} from '../../packages/contracts/src/market.ts';
import type {Adapter,MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';
import {TemporaryRestError} from '../../apps/server/src/exchanges/rest.ts';
import type {Engine} from '../../apps/server/src/market/engine.ts';
import {supervise} from '../../apps/server/src/market/supervisor.ts';

vi.mock('node:timers/promises',()=>({
  setTimeout:(ms:number,_value:undefined,{signal}:{signal:AbortSignal})=>new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);
    function stop(){clearTimeout(timer);reject(signal.reason);}
    if(signal.aborted) stop();
    else signal.addEventListener('abort',stop,{once:true});
  }),
}));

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
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({instrumentId:healthy.id,tradeId:'1'}));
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

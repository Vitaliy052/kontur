import {expect,it,vi} from 'vitest';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Instrument,SourceState} from '../../packages/contracts/src/market.ts';
import type {Adapter} from '../../apps/server/src/exchanges/adapter.ts';
import type {Engine} from '../../apps/server/src/market/engine.ts';
import {supervise} from '../../apps/server/src/market/supervisor.ts';
vi.mock('node:timers/promises',()=>({setTimeout:(ms:number,_value:undefined,{signal}:{signal:AbortSignal})=>new Promise<void>((resolve,reject)=>{
 const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);
 function stop(){clearTimeout(timer);reject(signal.reason);}if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
})}));
it('subscribes price-only instruments on revision and reports missing alerts without enabling an off exchange',async()=>{
 vi.useFakeTimers();const stop=new AbortController();const settings=structuredClone(profile);settings.btcGuard={enabled:false,percent:'1',windowSec:60,pauseSec:180};settings.turnover24h='99999999999';settings.marketFilters=undefined;
 const item:Instrument={id:'binance:usdt-perp:BTCUSDT',exchange:'binance',symbol:'BTCUSDT',base:'BTC',tickSize:'0.01',qtyStep:'1',price:'1',turnover24h:'1',updatedAt:Date.now()};
 let ids=['binance:usdt-perp:MISSINGUSDT'];const status:SourceState[]=[];
 const subscribe=vi.fn<Adapter['subscribe']>(()=>{let done!:(reason:string)=>void;return {ready:Promise.resolve(),done:new Promise<string>(r=>done=r),close:()=>done('closed')};});
 const adapter:Adapter={exchange:'binance',loadUniverse:async()=>[item],loadHistory:async()=>[],loadFunding:async()=>new Map(),subscribe};
 const engine={settings:{version:1,value:settings},workspaceRevision:0,priceAlerts:{revision:1,instrumentIds:()=>ids},readiness:()=>({}),status:(_exchange:string,s:SourceState)=>status.push(s),metrics:{queue(){}},drop(){},observe:async()=>{},seedLive:async()=>{},setScanning:vi.fn(),announceSeed(){},repairRange:()=>null,reset(){},resetLiquidations:async()=>{},store:{workspace:async()=>({value:{pins:[]}}),saveInstruments:async()=>{},saveBars:async()=>{},groupGap:async()=>{}}} as unknown as Engine;
 const catalogue=vi.spyOn(adapter,'loadUniverse'),save=vi.spyOn(engine.store,'saveInstruments');
 const workspace=vi.spyOn(engine.store,'workspace');
 const task=supervise(adapter,engine,stop.signal);
 try{
 await vi.advanceTimersByTimeAsync(0);expect(subscribe).not.toHaveBeenCalled();expect(status.at(-1)?.unavailableIds).toContain(ids[0]);
 ids=[item.id];engine.priceAlerts!.revision++;await vi.advanceTimersByTimeAsync(2100);expect(subscribe).toHaveBeenCalledOnce();expect(subscribe.mock.calls[0][0]).toEqual([item.symbol]);expect(engine.setScanning).toHaveBeenCalledWith(item.id,false);
 ids.push('bybit:usdt-perp:ETHUSDT');
 engine.priceAlerts!.revision++;await vi.advanceTimersByTimeAsync(2100);
 expect(catalogue).toHaveBeenCalledOnce();
 expect(save).toHaveBeenCalledOnce();
 expect(workspace).toHaveBeenCalledOnce();
 // Alert changes must not postpone periodic market refresh.
 await vi.advanceTimersByTimeAsync(296000);
 expect(catalogue).toHaveBeenCalledTimes(2);
 expect(save).toHaveBeenCalledTimes(2);
 ids.push('binance:usdt-perp:NEWUSDT');
 engine.priceAlerts!.revision++;await vi.advanceTimersByTimeAsync(2100);
 expect(catalogue).toHaveBeenCalledTimes(3);
 expect(status.at(-1)?.unavailableIds).toContain(ids.at(-1));
 engine.priceAlerts!.revision++;await vi.advanceTimersByTimeAsync(2100);
 expect(catalogue).toHaveBeenCalledTimes(3);
 settings.exchanges=[];engine.settings.version++;await vi.advanceTimersByTimeAsync(2100);expect(status.at(-1)?.state).toBe('off');
 engine.priceAlerts!.revision++;await vi.advanceTimersByTimeAsync(2100);expect(subscribe).toHaveBeenCalledOnce();
 }finally{stop.abort();await task;vi.useRealTimers();}
});
it('keeps BTC subscribed for the guard outside the screener filters without selecting it',async()=>{
 vi.useFakeTimers();const stop=new AbortController();const settings=structuredClone(profile);
 settings.exceptions=[];settings.priceCap='1';
 const item:Instrument={id:'binance:usdt-perp:BTCUSDT',exchange:'binance',symbol:'BTCUSDT',base:'BTC',tickSize:'0.01',qtyStep:'1',price:'90000',turnover24h:'999999999',updatedAt:Date.now()};
 let symbols:string[]=[];const statuses:SourceState[]=[];const scanning:boolean[]=[];
 const adapter:Adapter={exchange:'binance',loadUniverse:async()=>[item],loadHistory:async()=>[],loadFunding:async()=>new Map(),subscribe(next){symbols=next;let close!:()=>void;return {ready:Promise.resolve(),done:new Promise<string>(resolve=>{close=()=>resolve('closed');}),close:()=>close()};}};
 const engine={settings:{version:1,value:settings},workspaceRevision:0,readiness:()=>({}),status:(_exchange:string,s:SourceState)=>statuses.push(s),metrics:{queue(){}},drop(){},observe:async()=>{},seedLive:async()=>{},setScanning:(_id:string,value:boolean)=>scanning.push(value),announceSeed(){},repairRange:()=>null,reset(){},resetLiquidations:async()=>{},store:{workspace:async()=>({value:{pins:[]}}),saveInstruments:async()=>{},saveBars:async()=>{},groupGap:async()=>{}}} as unknown as Engine;
 const task=supervise(adapter,engine,stop.signal);
 try{await vi.advanceTimersByTimeAsync(0);expect(symbols).toEqual(['BTCUSDT']);expect(statuses.at(-1)?.selected).toBe(0);expect(scanning).toContain(false);}
 finally{stop.abort();await task;vi.useRealTimers();}
});

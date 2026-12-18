import {expect,it} from 'vitest';
import type {Bar} from '../../packages/contracts/src/market.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';
import {mergeChartBars,needsChartHistory,chartTimeSlots} from '../../apps/web/src/features/chart/chart-data.ts';
const bar=(openAt:number,options:Partial<Bar>={}):Bar=>({openAt,open:'800',high:'801',low:'799',close:'800',turnover:'1',final:true,quality:'complete',revision:2,...options});
for(const venue of ['binance','bybit']) for(const frame of ['1m','3m','5m','15m'] as ChartFrame[]) {
 it(`${venue} ${frame}: requests stale/gapped history even when candle count meets depth`,()=>{
  const step=frameMs(frame),now=frameBucket(Date.UTC(2026,11,4,12),frame)+1000;
  const fresh=Array.from({length:60},(_,i)=>bar(frameBucket(now,frame)-(59-i)*step));
  expect(needsChartHistory(fresh,frame,60,now)).toBe(false);
  expect(needsChartHistory(fresh.map(b=>({...b,openAt:b.openAt-100*step})),frame,60,now)).toBe(true);
  expect(needsChartHistory([...fresh.slice(0,30).map(b=>({...b,openAt:b.openAt-step})),...fresh.slice(30)],frame,60,now)).toBe(true);
 });
 it(`${venue} ${frame}: keeps complete/final/revised bars despite late snapshots`,()=>{
  const at=frameBucket(Date.UTC(2026,11,4),frame),final=bar(at);
  expect(mergeChartBars([final],[bar(at,{final:false,revision:30,close:'900'})])).toEqual([final]);
  expect(mergeChartBars([final],[bar(at,{revision:1,close:'900'})])).toEqual([final]);
  expect(mergeChartBars([final],[bar(at,{quality:'partial',revision:30})])).toEqual([final]);
  const corrected=bar(at,{quality:'corrected',revision:3,close:'802'});
  expect(mergeChartBars([final],[corrected])).toEqual([corrected]);
 });
 it(`${venue} ${frame}: leaves missing intervals empty without manufacturing candles`,()=>{
  const step=frameMs(frame),a=bar(0),b=bar(4*step);
  expect(chartTimeSlots([a,b],frame)).toEqual([0,step,2*step,3*step,4*step]);
  const long=chartTimeSlots([a,bar(100000*step)],frame);
  expect(long.length).toBeLessThanOrEqual(1002);
  expect(long[0]).toBe(0);expect(long.at(-1)).toBe(100000*step);
 });
}
import {Engine} from '../../apps/server/src/market/engine.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
it('returns prices without reading markers, gaps or OI and serves cached native candles without REST',async()=>{
 const {sharedNativeRequests}=await import('../../apps/server/src/market/chart-history.ts');
 const id='bybit:usdt-perp:ETHUSDT',step=frameMs('5m');
 const markers=()=>{throw Error('slow markers');};
 const store={chartInstrument:async()=>({status:'trading'}),markers,loadChartPanels:markers,gaps:markers} as unknown as Store;
 const engine=new Engine(store,{version:1,effectiveAt:0,value:profile},{publishBar(){},publishSignal(){},publishStatus(){}});
 let calls=0;
 const native=sharedNativeRequests(async(_id,before,limit)=>{
   calls++;return Array.from({length:limit},(_,i)=>bar(before-(limit-i)*step));
 });
 try{
   const view={days:30,frame:'5m' as const,native};
   expect((await engine.chart(id,undefined,50,{...view,mode:'local'})).bars).toHaveLength(0);
   expect(calls).toBe(0);
   const fresh=await engine.chart(id,undefined,50,{...view,mode:'sync'});
   expect(fresh.bars).toHaveLength(50);
   expect(fresh.deferred).toBe(true);
   expect((await engine.chart(id,undefined,50,{...view,mode:'local'})).bars).toEqual(fresh.bars);
   expect(calls).toBe(1);
 }finally{engine.clearOutput();}
});
for(const venue of ['binance','bybit']) for(const frame of ['1m','3m','5m','15m'] as ChartFrame[]) {
 it(`${venue} ${frame}: Engine.chart repairs a stale local window using native history, and retains honest emptiness on REST failure`,async()=>{
  const now=frameBucket(Date.now(),frame),step=frameMs(frame),id=`${venue}:usdt-perp:ANYUSDT`;
  const old=Array.from({length:100},(_,i)=>bar(now-(1000-i)*step));
  const store={bars:async()=>old,chartInstrument:async()=>({status:'trading',tickSize:'0.01'}),markers:async()=>[],gaps:async()=>[]} as unknown as Store;
  const engine=new Engine(store,{version:1,effectiveAt:now,value:profile},{publishBar(){},publishSignal(){},publishStatus(){}});
  try {
   const source=async(_id:string,before:number,limit:number)=>Array.from({length:limit},(_,i)=>bar(before-(limit-i)*step,{revision:0,close:'900'}));
   const fixed=await engine.chart(id,undefined,60,{days:30,frame,panels:false,load:source,native:source});
   expect(fixed.bars.length).toBeGreaterThanOrEqual(59);
   expect(fixed.bars.every(b=>b.close==='900'&&b.openAt>=now-60*step)).toBe(true);
   const unavailable=async()=>{throw Error('offline');};
   const failed=await engine.chart(id,undefined,60,{days:30,frame,panels:false,load:unavailable,native:unavailable});
   expect(failed.history?.unavailable).toBe(true);
   expect(failed.bars).toEqual([]);
  }finally{engine.clearOutput();}
 });
}
it('accepts a newer timestamped REST snapshot despite its source-local revision zero and rejects a late response',async()=>{
 const {mergeFallbackBars}=await import('../../apps/web/src/features/chart/chart-data.ts');
 const current=bar(0,{final:false,revision:200,lastTradeAt:5000});
 const fresh=bar(0,{final:false,revision:0,close:'900'});
 expect(mergeFallbackBars([current],new Map([[0,{bar:fresh,asOf:6000}]]))).toEqual([fresh]);
 expect(mergeFallbackBars([current],new Map([[0,{bar:fresh,asOf:4000}]]))).toEqual([current]);
 expect(mergeFallbackBars([bar(0)],new Map([[0,{bar:fresh,asOf:6000}]]))).toEqual([bar(0)]);
});
it('marks missing archive sources as unavailable rather than complete empty history',async()=>{
 const {loadChartPage,loadNativeChartPage}=await import('../../apps/server/src/market/chart-history.ts');
 const now=Date.now();
 expect((await loadChartPage([],{now,limit:60,days:30})).history.unavailable).toBe(true);
 expect((await loadNativeChartPage({now,limit:60,days:30,frame:'5m'})).history.unavailable).toBe(true);
});
it('bounds rendered gap whitespace to the requested chart window',async()=>{
 const bars=[bar(0),bar(924*180000)];
 expect(chartTimeSlots(bars,'3m',120).length).toBeLessThanOrEqual(122);
});

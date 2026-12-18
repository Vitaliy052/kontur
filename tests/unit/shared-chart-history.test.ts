import {expect,it,vi} from 'vitest';
import {SharedChartHistory} from '../../apps/server/src/market/shared-chart-history.ts';
import {queueNativeRequests} from '../../apps/server/src/market/chart-history.ts';
import {frameMs} from '../../packages/contracts/src/time.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';
const step=frameMs('1m'),id='binance:usdt-perp:BTCUSDT';
it('drops queued and active readers even when the shared history cache is disabled',async()=>{
  const gate=Promise.withResolvers<void>(),cancel=new AbortController();
  const signals:AbortSignal[]=[];
  const read=queueNativeRequests(async(_id,_before,_limit,_frame,signal)=>{
    signals.push(signal!);await gate.promise;return [];
  });
  const results=Promise.allSettled(Array.from({length:7},(_,i)=>read(id+i,999*step,1,'1m',cancel.signal)));
  await Promise.resolve();
  cancel.abort();
  gate.resolve();
  await results;
  expect(signals).toHaveLength(4);
  expect(signals.every(signal=>signal.aborted)).toBe(true);
});

it('keeps foreground slots free even when metric work arrives first',async()=>{
  const gate=Promise.withResolvers<void>();
  const starts:string[]=[];
  const cache=new SharedChartHistory(async(key,before)=>{
    starts.push(key);await gate.promise;return [bar(before-step)];
  },{network:new AbortController()});
  const jobs=Array.from({length:6},(_,i)=>cache.read(id+i,999*step,1,'1m',undefined,{background:true}));
  jobs.push(cache.read(id,999*step,1,'1m'));
  await Promise.resolve();
  const initial=starts.slice();
  gate.resolve();await Promise.all(jobs);
  expect(initial).toContain(id);
});
it('aborts active loads and skips all queued work once the last reader leaves',async()=>{
  const gate=Promise.withResolvers<void>(),controller=new AbortController();
  const starts:AbortSignal[]=[];
  const cache=new SharedChartHistory(async(_id,_before,_limit,_frame,signal)=>{
    starts.push(signal!);await gate.promise;return [];
  });
  const jobs=Array.from({length:9},(_,i)=>cache.read(id+i,999*step,1,'1m',controller.signal));
  await Promise.resolve();
  expect(starts).toHaveLength(4);
  controller.abort();
  await Promise.allSettled(jobs);
  gate.resolve();
  await vi.waitFor(()=>expect(cache.stats().pending).toBe(0));
  expect(starts).toHaveLength(4);
  expect(starts.every(signal=>signal.aborted)).toBe(true);
});
it('a 3m repair cannot evict other timeframes of the same symbol',async()=>{
  const {cache,load,before}=fixture();
  await cache.read(id,before,10,'1m');
  cache.invalidate(id,undefined,undefined,'3m');
  await cache.read(id,before,10,'1m');
  expect(load).toHaveBeenCalledTimes(1);
});
it('offers known bars without calling the source when charts are paused, then resumes only on demand',async()=>{
  let pause=new AbortController();
  const {cache,load,advance,before}=fixture({network:{get signal(){return pause.signal;}}});
  await cache.read(id,before,20,'1m');
  advance(3000);pause.abort();
  await expect(cache.read(id,before,20,'1m')).rejects.toMatchObject({bars:expect.arrayContaining([bar(before-2*step)])});
  pause=new AbortController();
  expect(load).toHaveBeenCalledTimes(1);
  await cache.read(id,before,20,'1m');
  expect(load).toHaveBeenCalledTimes(2);
});
const bar=(openAt:number):Bar=>({openAt,open:'1',high:'2',low:'1',close:'2',turnover:'10',final:true,quality:'complete',revision:0});
function fixture(options={}) {
  let now=step*10000+23000;
  const load=vi.fn(async(_id:string,before:number,limit:number)=>Array.from({length:limit},(_,i)=>({...bar(before-(limit-i)*step),final:before-(limit-i-1)*step<=now})));
  const cache=new SharedChartHistory(load,{now:()=>now,...options});
  return {cache,load,advance:(ms:number)=>now+=ms,before:step*10001};
}
it('shares overlapping in-flight windows and only loads missing history regardless of depth',async()=>{
  const {cache,load,before}=fixture();
  const [a,b]=await Promise.all([cache.read(id,before,100,'1m'),cache.read(id,before,500,'1m')]);
  expect(a).toHaveLength(100);expect(b).toHaveLength(500);
  expect(load.mock.calls.reduce((n,c)=>n+c[2],0)).toBe(500);
  await cache.read(id,before,250,'1m');expect(load).toHaveBeenCalledTimes(2);
  a[0].close='999';expect((await cache.read(id,before,100,'1m'))[0].close).toBe('2');
});
it('refreshes three tail bars after 2 seconds and forces interval closure before expiry',async()=>{
  const {cache,load,advance,before}=fixture();
  await cache.read(id,before,250,'1m');advance(2100);await cache.read(id,before,250,'1m');
  expect(load.mock.calls.at(-1)?.[2]).toBe(3);
  advance(36000);await cache.read(id,before+step,250,'1m');
  expect(load.mock.calls.at(-1)?.[2]).toBeLessThanOrEqual(4);
  expect((await cache.read(id,before+step,250,'1m')).at(-2)?.final).toBe(true);
});
it('isolates full instrument ids and frames and reuses a closed slice',async()=>{
  const {cache,load,advance,before}=fixture();
  await cache.read(id,before-100*step,50,'1m');advance(6000);
  await cache.read(id,before-100*step,20,'1m');expect(load).toHaveBeenCalledTimes(1);
  await cache.read(id.replace('binance','bybit'),before-100*step,20,'1m');expect(load).toHaveBeenCalledTimes(2);
});
it('does not pin errors as empty coverage and retries successful holes after a bounded interval',async()=>{
  const {cache,load,advance,before}=fixture();
  load.mockRejectedValueOnce(Error('429'));
  await expect(cache.read(id,before,10,'1m')).rejects.toThrow();
  load.mockResolvedValueOnce([]);expect(await cache.read(id,before,10,'1m')).toEqual([]);
  await cache.read(id,before,10,'1m');expect(load).toHaveBeenCalledTimes(2);
  advance(31000);expect(await cache.read(id,before,10,'1m')).toHaveLength(10);
  expect(cache.stats().pending).toBe(0);
});
it('invalidates a series while an old result is in flight',async()=>{
  let finish!:(bars:Bar[])=>void;
  const source=vi.fn(()=>new Promise<Bar[]>(r=>finish=r));
  const cache=new SharedChartHistory(source,{now:()=>1000*step});
  const pending=cache.read(id,999*step,1,'1m');await vi.waitFor(()=>expect(source).toHaveBeenCalled());
  cache.invalidate(id);finish([bar(998*step)]);
  await expect(pending).rejects.toThrow(/invalidated/);
  expect(cache.stats().bars).toBe(0);
});
it('bounds cached bytes and series across catalogue churn',async()=>{
  const {cache,before}=fixture({maxBytes:20000,maxSeries:3});
  for(let i=0;i<20;i++)await cache.read(id+i,before,100,'1m');
  expect(cache.stats().bytes).toBeLessThanOrEqual(20000);
  expect(cache.stats().series).toBeLessThanOrEqual(3);
  expect(cache.stats().evictions).toBeGreaterThan(0);
});
it('keeps Bybit independent of an overloaded Binance queue and releases every slot',async()=>{
  let release!:()=>void;const gate=new Promise<void>(r=>release=r);
  const load=vi.fn(async(key:string,before:number)=>{if(key.startsWith('binance'))await gate;return [bar(before-step)];});
  const cache=new SharedChartHistory(load,{now:()=>1000*step,maxPending:4});
  const requests=Array.from({length:4},(_,i)=>cache.read(id+i,999*step,1,'1m'));
  await expect(cache.read(id+'overflow',999*step,1,'1m')).rejects.toThrow();
  expect(await cache.read('bybit:usdt-perp:BTCUSDT',999*step,1,'1m')).toHaveLength(1);
  release();await Promise.all(requests);expect(cache.stats().pending).toBe(0);
});
it('lets one consumer abort while the shared request completes for another',async()=>{
  let finish!:(bars:Bar[])=>void;
  const cache=new SharedChartHistory(()=>new Promise<Bar[]>(r=>finish=r),{now:()=>1000*step});
  const controller=new AbortController();
  const a=cache.read(id,999*step,1,'1m',controller.signal),b=cache.read(id,999*step,1,'1m');
  const rejected=expect(a).rejects.toThrow();controller.abort();
  await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));finish([bar(998*step)]);
  await rejected;expect(await b).toHaveLength(1);expect(cache.stats().pending).toBe(0);
});
it('rechecks flights after waking so two widening waiters do not duplicate the missing suffix',async()=>{
  const {cache,load,before}=fixture();
  await Promise.all([cache.read(id,before,100,'1m'),cache.read(id,before,500,'1m'),cache.read(id,before,500,'1m')]);
  expect(load.mock.calls.reduce((n,c)=>n+c[2],0)).toBe(500);
});
it('retains confirmed candles and marks an incomplete successful refresh unavailable',async()=>{
  const {cache,load,advance,before}=fixture();
  await cache.read(id,before,10,'1m');advance(2100);
  load.mockResolvedValueOnce([bar(before-step)]);
  await expect(cache.read(id,before,10,'1m')).rejects.toMatchObject({bars:expect.arrayContaining([expect.objectContaining({openAt:before-2*step})])});
  await expect(cache.read(id,before,10,'1m')).rejects.toThrow();expect(load).toHaveBeenCalledTimes(2);
  advance(31000);expect(await cache.read(id,before,10,'1m')).toHaveLength(10);
});
it('does not make a retained superior candle younger when an inferior observation arrives',async()=>{
  const {cache,load,advance,before}=fixture();
  const superior={...bar(before-step),quality:'corrected' as const,revision:10,lastTradeAt:before-1};
  load.mockResolvedValueOnce([superior]);await cache.read(id,before,1,'1m');
  const age=cache.asOf(id,before,1,'1m');advance(2100);
  load.mockResolvedValueOnce([{...superior,revision:0,lastTradeAt:before-100}]);
  await cache.read(id,before,1,'1m');expect(cache.asOf(id,before,1,'1m')).toBe(age);
});
it('admits 32 of 40 distinct cold windows and leaves the other exchange available',async()=>{
  let release!:()=>void;const gate=new Promise<void>(r=>release=r);
  const cache=new SharedChartHistory(async(key,before)=>{if(key.startsWith('binance'))await gate;return [bar(before-step)];},{now:()=>1000*step});
  const work=Array.from({length:40},(_,i)=>cache.read(id+i,999*step,1,'1m'));
  const all=Promise.allSettled(work);
  expect(cache.stats().pending).toBe(32);expect(cache.stats().rejected).toBe(8);
  expect(cache.stats().exchanges.binance).toMatchObject({rejected:8,pending:32,queued:28});
  await cache.read('bybit:usdt-perp:BTCUSDT',999*step,1,'1m');
  release();const results=await all;
  expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(32);expect(cache.stats().pending).toBe(0);
});
it('shares a transient retry among waiting readers',async()=>{
  const {cache,load,before}=fixture();load.mockRejectedValueOnce(new TypeError('network'));
  await Promise.all([cache.read(id,before,10,'1m'),cache.read(id,before,10,'1m')]);
  expect(load).toHaveBeenCalledTimes(2);expect(cache.stats().retries).toBe(1);expect(cache.stats().pending).toBe(0);
});
it('reuses a confirmed closed event slice near the live tail',async()=>{
  const {cache,load,advance,before}=fixture();
  await cache.read(id,before-step,20,'1m',undefined,{fixed:true});advance(6000);
  await cache.read(id,before-step,20,'1m',undefined,{fixed:true});expect(load).toHaveBeenCalledTimes(1);
});
it('releases timed out work and ignores a late source completion',async()=>{
  vi.useFakeTimers();
  try {
    let finish!:(bars:Bar[])=>void;
    const cache=new SharedChartHistory(()=>new Promise<Bar[]>(r=>finish=r),{now:()=>1000*step});
    const result=cache.read(id,999*step,1,'1m');
    const rejection=expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(13001);await rejection;
    expect(cache.stats().pending).toBe(0);finish([bar(998*step)]);
    await vi.advanceTimersByTimeAsync(1);expect(cache.stats().bars).toBe(0);
  }finally {vi.useRealTimers();}
});
it('keeps every supported native interval distinct and fills a long idle gap without inventing bars',async()=>{
  let now=Date.UTC(2026,11,8,12,0,23);
  const load=vi.fn(async(_id:string,before:number,count:number,frame:import('../../packages/contracts/src/time.ts').ChartFrame)=>
    Array.from({length:count},(_,i)=>({...bar(before-(count-i)*frameMs(frame)),final:before-(count-i-1)*frameMs(frame)<=now})));
  const cache=new SharedChartHistory(load,{now:()=>now});
  for(const frame of ['1m','3m','5m','15m','1h','4h','1d'] as const) {
    const step=frameMs(frame),before=Math.floor(now/step)*step+step;
    const bars=await cache.read(id,before,100,frame);expect(bars).toHaveLength(100);
    expect(bars.every((v,i)=>!i||v.openAt-bars[i-1].openAt===step)).toBe(true);
  }
  now+=10*step;
  const before=Math.floor(now/step)*step+step;
  const bars=await cache.read(id,before,100,'1m');
  expect(bars).toHaveLength(100);expect(bars.every((v,i)=>!i||v.openAt-bars[i-1].openAt===step)).toBe(true);
  expect(load.mock.calls.at(-1)?.[2]).toBe(11);
});
it.each([1,2,5])('accepts a new listing with only %i candles after confirming its empty prefix',async(available)=>{
  const {cache,load,advance,before}=fixture();
  const listing=before-available*step;
  load.mockImplementation(async(_id,end,count)=>Array.from({length:count},(_,i)=>bar(end-(count-i)*step)).filter(v=>v.openAt>=listing));
  expect(await cache.read(id,before,120,'1m')).toHaveLength(available);
  advance(8100);
  expect(await cache.read(id,before,120,'1m')).toHaveLength(available);
  // Empty prefix coverage expires: older candles subsequently supplied by the
  // source must become visible rather than being treated as a permanent floor.
  advance(31000);
  load.mockImplementation(async(_id,end,count)=>Array.from({length:count},(_,i)=>bar(end-(count-i)*step)));
  expect(await cache.read(id,before,120,'1m')).toHaveLength(120);
});
it('does not classify an internal hole as a listing boundary',async()=>{
  const {cache,load,before}=fixture();
  load.mockImplementation(async(_id,end,count)=>Array.from({length:count},(_,i)=>bar(end-(count-i)*step))
    .filter(v=>v.openAt!==before-3*step));
  await expect(cache.read(id,before,5,'1m')).rejects.toMatchObject({bars:expect.any(Array)});
});
it('keeps an omitted known prefix candle unavailable even if a prefix check is empty',async()=>{
  const {cache,load,advance,before}=fixture();
  await cache.read(id,before,3,'1m');
  advance(2100);
  load.mockImplementation(async(_id,end,count)=>Array.from({length:count},(_,i)=>bar(end-(count-i)*step))
    .filter(v=>v.openAt>before-3*step));
  await expect(cache.read(id,before,3,'1m')).rejects.toMatchObject({bars:expect.arrayContaining([bar(before-3*step)])});
});
it('retains known candles but reports an empty refresh as unavailable',async()=>{
  const {cache,load,advance,before}=fixture();
  await cache.read(id,before,3,'1m');
  advance(2100);load.mockResolvedValue([]);
  await expect(cache.read(id,before,3,'1m')).rejects.toMatchObject({bars:expect.arrayContaining([bar(before-3*step)])});
});
it('keeps the available listing candles when its prefix confirmation fails',async()=>{
  const {cache,load,before}=fixture();
  load.mockImplementation(async(_id,end)=>{
    if(end<before)throw Error('prefix unavailable');
    return Array.from({length:5},(_,i)=>bar(before-(5-i)*step));
  });
  await expect(cache.read(id,before,120,'1m')).rejects.toMatchObject({bars:expect.arrayContaining([bar(before-step)])});
});
it('does not confirm a listing boundary from a nonempty incomplete prefix',async()=>{
  const {cache,load,before}=fixture();
  load.mockImplementation(async(_id,end)=>end===before?
    Array.from({length:5},(_,i)=>bar(before-(5-i)*step)):[bar(end-step)]);
  await expect(cache.read(id,before,120,'1m')).rejects.toMatchObject({bars:expect.arrayContaining([bar(before-step)])});
});
it('shares the bounded listing-prefix check between concurrent viewers',async()=>{
  const {cache,load,before}=fixture();
  load.mockImplementation(async(_id,end)=>end===before?
    Array.from({length:5},(_,i)=>bar(before-(5-i)*step)):[]);
  const windows=await Promise.all([cache.read(id,before,120,'1m'),cache.read(id,before,120,'1m')]);
  expect(windows.map(bars=>bars.length)).toEqual([5,5]);
  expect(load).toHaveBeenCalledTimes(2);
  expect(cache.stats().pending).toBe(0);
});
it('bounds a stalled prefix check and retains the candles already received',async()=>{
  vi.useFakeTimers();
  try {
    const {cache,load,before}=fixture();
    let finish!:(bars:Bar[])=>void;
    load.mockImplementation(async(_id,end)=>end===before?
      Array.from({length:5},(_,i)=>bar(before-(5-i)*step)):
      new Promise<Bar[]>(resolve=>finish=resolve));
    const result=cache.read(id,before,120,'1m');
    const rejected=expect(result).rejects.toMatchObject({bars:expect.arrayContaining([bar(before-step)])});
    await vi.advanceTimersByTimeAsync(13001);await rejected;
    expect(cache.stats().pending).toBe(0);
    finish([]);await vi.advanceTimersByTimeAsync(1);
    expect(cache.stats().bars).toBe(5);
  }finally {vi.useRealTimers();}
});

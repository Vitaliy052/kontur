import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {Bar} from '../../packages/contracts/src/market.ts';
import type {Chart} from '../../packages/contracts/src/wire.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';
import {fetchChartArchive} from '../../apps/web/src/features/chart/chart-data.ts';
import {useChartHistory} from '../../apps/web/src/features/chart/use-chart-history.ts';
import {clearRecentCharts} from '../../apps/web/src/features/chart/recent-chart.ts';

const lifecycle=vi.hoisted(()=>({cleanups:[] as (()=>void)[],refs:[] as {current:unknown}[],states:[] as {value:unknown}[]}));
vi.mock('react',async original=>({
 ...await original<typeof import('react')>(),
 useEffect:(effect:()=>undefined|(()=>void))=>{const cleanup=effect();if(cleanup)lifecycle.cleanups.push(cleanup);},
 useRef:(value:unknown)=>{const ref={current:value};lifecycle.refs.push(ref);return ref;},
 useState:(initial:unknown)=>{
  const state={value:initial};lifecycle.states.push(state);
  return [state.value,(next:unknown)=>{state.value=typeof next==='function'?next(state.value):next;}];
 },
}));
vi.mock('../../apps/web/src/features/chart/chart-data.ts',async original=>({
 ...await original<typeof import('../../apps/web/src/features/chart/chart-data.ts')>(),fetchChartArchive:vi.fn(),
}));

const id='binance:usdt-perp:ANYUSDT';
const epoch=Date.UTC(2026,11,4,12);
const response=(frame:ChartFrame,count:number,unavailable=false):Chart=>{
 const step=frameMs(frame),now=frameBucket(Date.now(),frame);
 const bars:Bar[]=Array.from({length:count},(_,i)=>({openAt:now-(count-i)*step,
  open:'1',high:'1',low:'1',close:'1',turnover:'1',final:true,quality:'complete',revision:0}));
 return {instrumentId:id,bars,signals:[],oi:[],liq:[],status:'История',history:{nextBefore:null,unavailable}};
};
beforeEach(()=>{vi.stubGlobal('document',Object.assign(new EventTarget(),{hidden:false}));vi.useFakeTimers();vi.setSystemTime(epoch);vi.mocked(fetchChartArchive).mockReset();lifecycle.refs=[];lifecycle.states=[];});
afterEach(()=>{for(const cleanup of lifecycle.cleanups.splice(0))cleanup();clearRecentCharts();vi.unstubAllGlobals();vi.useRealTimers();});
const limits=()=>vi.mocked(fetchChartArchive).mock.calls.map(call=>call[5]);
const latestState=()=>lifecycle.states[0].value as {chart:Chart;unavailable:boolean};

it('suspends hidden history and repairs only after missing the tail horizon',async()=>{
 const hide=(hidden:boolean)=>{
  Object.assign(document,{hidden});
  document.dispatchEvent(new Event('visibilitychange'));
 };
 vi.mocked(fetchChartArchive).mockImplementation(async()=>response('1m',99));
 hide(true);
 useChartHistory(id,'1m',100);
 await vi.advanceTimersByTimeAsync(8000);
 expect(limits()).toEqual([]);
 hide(false);
 await vi.advanceTimersByTimeAsync(0);
 hide(true);
 await vi.advanceTimersByTimeAsync(10000);
 expect(limits()).toEqual([100]);
 hide(false);
 await vi.advanceTimersByTimeAsync(0);
 hide(true);
 await vi.advanceTimersByTimeAsync(240000);
 expect(limits()).toEqual([100,3]);
 hide(false);
 await vi.advanceTimersByTimeAsync(8000);
 expect(limits()).toEqual([100,3,100,3]);
});

it('replaces an unavailable HTTP200 history page after a successful full retry',async()=>{
 vi.mocked(fetchChartArchive).mockResolvedValueOnce(response('3m',0,true)).mockImplementation(async()=>response('3m',99));
 useChartHistory(id,'3m',100);
 await vi.advanceTimersByTimeAsync(8000);
 expect(latestState().unavailable).toBe(false);
 expect(latestState().chart.history?.unavailable).toBe(false);
 expect(latestState().chart.bars).toHaveLength(99);
});
it('replaces the full window after offline recovery instead of retaining older disconnected candles',async()=>{
 vi.mocked(fetchChartArchive).mockResolvedValueOnce(response('3m',99)).mockImplementation(async()=>response('3m',20));
 useChartHistory(id,'3m',100);
 await vi.advanceTimersByTimeAsync(0);
 vi.setSystemTime(epoch+1000*frameMs('3m'));
 await vi.advanceTimersByTimeAsync(8000);
 expect(latestState().chart.bars).toEqual(response('3m',20).bars);
});

for(const frame of ['1m','3m','5m','15m'] as ChartFrame[]) {
 for(const [depth,count] of [[100,99],[400,20],[100,0]]) {
  it(`${frame}: after authoritative ${count} of ${depth} candles, polls only the three-candle tail`,async()=>{
   vi.mocked(fetchChartArchive).mockImplementation(async()=>response(frame,count));
   useChartHistory(id,frame,depth);
   await vi.advanceTimersByTimeAsync(8000);
   expect(limits()).toEqual([depth,3]);
  });
 }
 it(`${frame}: repairs missed ten intervals once, then resumes bounded tail polling`,async()=>{
  vi.mocked(fetchChartArchive).mockImplementation(async()=>response(frame,99));
  useChartHistory(id,frame,100);
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(epoch+10*frameMs(frame));
  await vi.advanceTimersByTimeAsync(16000);
  expect(limits()).toEqual([100,100,3]);
 });
 it(`${frame}: failed full repair does not advance coverage and retries full depth`,async()=>{
  let calls=0;
  vi.mocked(fetchChartArchive).mockImplementation(async()=>response(frame,99,++calls===2));
  useChartHistory(id,frame,100);
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(epoch+10*frameMs(frame));
  await vi.advanceTimersByTimeAsync(24000);
  expect(limits()).toEqual([100,100,100,3]);
 });
}

it('accepts a known genuine upstream gap without repeatedly refetching its full window',async()=>{
 vi.mocked(fetchChartArchive).mockImplementation(async()=>{
  const chart=response('3m',100);
  chart.bars.splice(30,1);
  return chart;
 });
 useChartHistory(id,'3m',100);
 await vi.advanceTimersByTimeAsync(16000);
 expect(limits()).toEqual([100,3,3]);
});
it('retries the full window when the initial request rejects',async()=>{
 vi.mocked(fetchChartArchive).mockRejectedValueOnce(Error('offline')).mockResolvedValue(response('3m',20));
 useChartHistory(id,'3m',400);
 await vi.advanceTimersByTimeAsync(16000);
 expect(limits()).toEqual([400,400,3]);
});
it('uses the query start watermark so a slow response cannot hide a missed tail horizon',async()=>{
 let finish:((chart:Chart)=>void)|undefined;
 vi.mocked(fetchChartArchive).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
  .mockImplementation(async()=>response('3m',99));
 useChartHistory(id,'3m',100);
 vi.setSystemTime(epoch+10*frameMs('3m'));
 finish!(response('3m',99));
 await vi.advanceTimersByTimeAsync(8000);
 expect(limits()).toEqual([100,100]);
});

for(const frame of ['1m','3m','5m','15m'] as ChartFrame[]) {
 it(`${frame}: with current refresh disabled, skips tails but repairs a missed coverage horizon once`,async()=>{
  vi.mocked(fetchChartArchive).mockImplementation(async()=>response(frame,99));
  useChartHistory(id,frame,100,true,false,false);
  await vi.advanceTimersByTimeAsync(8000);
  expect(limits()).toEqual([100]);
  vi.setSystemTime(epoch+10*frameMs(frame));
  await vi.advanceTimersByTimeAsync(16000);
  expect(limits()).toEqual([100,100]);
  lifecycle.refs[0].current=true;
  await vi.advanceTimersByTimeAsync(8000);
  expect(limits()).toEqual([100,100,3]);
 });
 it(`${frame}: with current refresh disabled, retries failed full repairs until successful`,async()=>{
  let calls=0;
  vi.mocked(fetchChartArchive).mockImplementation(async()=>response(frame,99,++calls===2));
  useChartHistory(id,frame,100,true,false,false);
  await vi.advanceTimersByTimeAsync(8000);
  vi.setSystemTime(epoch+10*frameMs(frame));
  await vi.advanceTimersByTimeAsync(24000);
  expect(limits()).toEqual([100,100,100]);
 });
}

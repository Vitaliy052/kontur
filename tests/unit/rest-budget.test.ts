import {afterEach,expect,it,vi} from 'vitest';
import {SharedChartHistory} from '../../apps/server/src/market/shared-chart-history.ts';
import {RestClient,TemporaryRestError} from '../../apps/server/src/exchanges/rest.ts';
import {readTradingListings} from '../../apps/server/src/listings/trading.ts';

vi.mock('node:timers/promises',()=>({
  setTimeout:(ms:number,_:unknown,{signal}:{signal:AbortSignal})=>new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(resolve,ms);
    signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});
  }),
}));
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
const host='https://fapi.binance.com';
it('halts requests to the Bybit host for ten minutes on an explicit IP ban',async()=>{
  vi.useFakeTimers();
  const api='https://api.bybit.com',signal=new AbortController().signal;
  const fetcher=vi.fn(async()=>Response.json([])).mockResolvedValueOnce(new Response('access too frequent',{status:403}));
  vi.stubGlobal('fetch',fetcher);
  await expect(new RestClient(api,600).get('/v5/market/kline',1,signal)).rejects.toThrow('403');
  const other=new RestClient(api,600).get('/v5/market/tickers',1,signal);
  await vi.advanceTimersByTimeAsync(599999);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await other;
});
it('observes a Bybit API throttle returned inside a successful HTTP response',async()=>{
  vi.useFakeTimers();
  const api='https://api.bybit.com',signal=new AbortController().signal;
  const fetcher=vi.fn(async()=>Response.json({retCode:0})).mockResolvedValueOnce(Response.json({retCode:10006}));
  vi.stubGlobal('fetch',fetcher);
  await expect(new RestClient(api,600).get('/v5/market/kline',1,signal)).rejects.toThrow('10006');
  const other=new RestClient(api,600).get('/v5/market/tickers',1,signal);
  await vi.advanceTimersByTimeAsync(29999);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await other;
});

it.each([429,418])('shares a %i pause across spot checks, historical OI and regular REST only on the affected host',async status=>{
  vi.useFakeTimers();
  const first=new RestClient(host,1000),second=new RestClient(host,150);
  const signal=new AbortController().signal;
  const fetcher=vi.fn(async()=>Response.json({symbols:[]})).mockResolvedValueOnce(
    new Response(null,{status,headers:{'retry-after':status===429?'2':'80'}}));
  vi.stubGlobal('fetch',fetcher);
  await expect(first.get('/a',1,signal)).rejects.toBeInstanceOf(TemporaryRestError);
  const oi=second.get('/b',1,signal);
  const listing=readTradingListings('binance',['perpetual'],signal);
  await new RestClient('https://api.bybit.com',600).get('/c',1,signal);
  await vi.advanceTimersByTimeAsync((status===429?30000:80000)-1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([oi,listing]);
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it('paces REST proactively from the weight observed by a listing request and honours cancellation',async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(60_000);
  const controller=new AbortController();
  const fetcher=vi.fn(async()=>Response.json({symbols:[]},{headers:{'X-MBX-USED-WEIGHT-1M':'900'}}));
  vi.stubGlobal('fetch',fetcher);
  await readTradingListings('binance',['perpetual'],controller.signal);
  const rest=new RestClient(host,1000);
  const next=rest.get('/b',1,controller.signal);
  await vi.advanceTimersByTimeAsync(599);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await next;
  expect(fetcher).toHaveBeenCalledTimes(2);
  const pending=rest.get('/c',1,controller.signal);
  await vi.advanceTimersByTimeAsync(100);
  controller.abort();
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('admits visible charts before waiting scanner work without starving the scanner',async()=>{
  vi.useFakeTimers();
  const client=new RestClient(host,600);
  const signal=new AbortController().signal;
  const calls:string[]=[];
  vi.stubGlobal('fetch',async(url:URL)=>{calls.push(url.pathname);return Response.json([]);});
  await client.get('/first',1,signal);
  const work=[client.get('/warm',1,signal),client.get('/oi',1,signal),
    ...[1,2,3,4].map(n=>client.get('/chart'+n,1,signal,{}))];
  await vi.advanceTimersByTimeAsync(600);
  await Promise.all(work);
  expect(calls).toEqual(['/first','/chart1','/chart2','/chart3','/warm','/chart4','/oi']);
});

it('starts the chart deadline after the host cooldown, even beyond 13 seconds',async()=>{
  vi.useFakeTimers();
  const client=new RestClient(host,1000),signal=new AbortController().signal;
  const fetcher=vi.fn(async()=>Response.json([])).mockResolvedValueOnce(new Response(null,{status:429}));
  vi.stubGlobal('fetch',fetcher);
  await expect(client.get('/warm',1,signal)).rejects.toThrow('429');
  const timeout=vi.spyOn(AbortSignal,'timeout');
  try {
    const cache=new SharedChartHistory(async(_id,_before,_limit,_frame,_signal,options)=>
      client.get('/chart',1,signal,options));
    const result=cache.read('binance:usdt-perp:BTCUSDT',180000,1,'1m');
    await vi.advanceTimersByTimeAsync(29999);
    expect(timeout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual([]);
    expect(timeout).toHaveBeenCalledWith(12000);
    expect(cache.stats().exchanges.binance.restQueueWaitMs).toBeGreaterThanOrEqual(30000);
  } finally {timeout.mockRestore();}
});

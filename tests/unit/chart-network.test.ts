import {afterEach,it,expect,vi} from 'vitest';
import {RestClient} from '../../apps/server/src/exchanges/rest.ts';
import {ChartNetwork} from '../../apps/server/src/exchanges/chart-network.ts';
import {binanceAdapter} from '../../apps/server/src/exchanges/binance/adapter.ts';
import {bybitAdapter} from '../../apps/server/src/exchanges/bybit/adapter.ts';

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
const signal=new AbortController().signal;
it('retries a live OI connection timeout once through the same budget and limits repeated failures',async()=>{
  const network=new ChartNetwork(),client=new RestClient('https://test.example',1000,network);
  const timeout=new TypeError('fetch failed',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});
  const fetcher=vi.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce(Response.json({openInterest:'1'}))
    .mockRejectedValue(timeout);
  vi.stubGlobal('fetch',fetcher);
  const path='/fapi/v1/openInterest?symbol=BTCUSDT';
  await expect(client.get(path,1,signal)).resolves.toEqual({openInterest:'1'});
  await expect(client.get(path,1,signal)).rejects.toThrow('UND_ERR_CONNECT_TIMEOUT');
  await expect(client.get('/fapi/v1/klines',1,signal)).rejects.toThrow('UND_ERR_CONNECT_TIMEOUT');
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(network.stats().traffic.liveOi).toMatchObject({requests:3,errors:2});
});

it('does not retry a live OI rate limit or a cancelled request',async()=>{
  const fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:429}));
  vi.stubGlobal('fetch',fetcher);
  const client=new RestClient('https://test.example',1000);
  await expect(client.get('/fapi/v1/openInterest',1,signal)).rejects.toThrow('429');
  await expect(client.get('/fapi/v1/openInterest',1,AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});
  expect(fetcher).toHaveBeenCalledOnce();
});

it('counts live Binance OI separately from scanner history even with charts paused',async()=>{
  const network=new ChartNetwork();
  network.setLocalOnly(true);
  vi.stubGlobal('fetch',async()=>Response.json({}));
  const client=new RestClient('https://test.example',600,network);
  await client.get('/fapi/v1/openInterest?symbol=BTCUSDT',1,signal);
  expect(network.stats().traffic).toMatchObject({
    liveOi:{requests:1,bytes:2},scanner:{requests:0},oi:{requests:0},
  });
});
it('blocks candles, chart OI and funding on both adapters without stopping scanner reads',async()=>{
  const network=new ChartNetwork();
  network.setLocalOnly(true);
  const fetcher=vi.fn(async(url:URL)=>Response.json(url.pathname.startsWith('/v5/')?
    {retCode:0,retMsg:'OK',result:{category:'linear',symbol:'BTCUSDT',list:[]}}:[]));
  vi.stubGlobal('fetch',fetcher);
  const adapters=[binanceAdapter(undefined,network),bybitAdapter(undefined,network)];
  const now=Date.now();
  for(const adapter of adapters){
    await expect(adapter.loadChartBars!('BTCUSDT',now,250,signal,'1h')).rejects.toMatchObject({name:'AbortError'});
    await expect(adapter.loadOiHistory!('BTCUSDT',now,250,signal)).rejects.toMatchObject({name:'AbortError'});
    await expect(adapter.loadFunding(signal)).rejects.toMatchObject({name:'AbortError'});
  }
  expect(fetcher).not.toHaveBeenCalled();
  for(const adapter of adapters)await adapter.loadHistory('BTCUSDT',now,3,signal);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(network.stats().traffic.scanner.requests).toBe(2);
});

it('allows a burst of two starts and refills at three per second',async()=>{
  vi.useFakeTimers();
  const network=new ChartNetwork();
  const fetcher=vi.fn(async()=>Response.json([]));
  vi.stubGlobal('fetch',fetcher);
  const work=Array.from({length:6},(_,i)=>new RestClient('https://host'+i+'.example',600,network).get('/chart',1,signal,{}));
  await vi.advanceTimersByTimeAsync(333);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(666);
  expect(fetcher).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(400);
  await Promise.all(work);
  expect(fetcher).toHaveBeenCalledTimes(6);
});

it('stops consuming an oversized chart response and charges the received bytes',async()=>{
  const network=new ChartNetwork(),client=new RestClient('https://test.example',600,network);
  vi.stubGlobal('fetch',async()=>Response.json('x'.repeat(2*1024*1024)));
  await expect(client.get('/large',1,signal,{})).rejects.toThrow(/размер/i);
  expect(network.stats().traffic.charts.bytes).toBeGreaterThanOrEqual(2*1024*1024);
  expect(network.stats().active).toBe(0);
});

it('limits both venues together, prioritizes price, and never queues scanner requests behind chart permits',async()=>{
  vi.useFakeTimers();
  const network=new ChartNetwork(),calls:string[]=[];
  const gate=Promise.withResolvers<void>();
  vi.stubGlobal('fetch',async(url:URL)=>{
    calls.push(url.pathname);
    if(url.pathname!=='/scanner')await gate.promise;
    return Response.json([]);
  });
  const read=(name:string,background=false)=>new RestClient('https://'+name+'.example',600,network)
    .get('/'+name,1,signal,{background});
  const all=[read('a'),read('b',true),read('c',true),read('d')];
  await vi.advanceTimersByTimeAsync(2000);
  expect(calls).toEqual(['/a','/b']);
  await new RestClient('https://a.example',600,network).get('/scanner',1,signal);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(1000);
  await Promise.all(all);
  expect(calls).toEqual(['/a','/b','/scanner','/d','/c']);
  expect(network.stats().traffic.scanner.requests).toBe(1);
  expect(network.stats().traffic.charts.bytes).toBe(4);
  expect(network.stats().active).toBe(0);
});

it('cancels the queue and the transport, stays local until explicitly resumed',async()=>{
  const network=new ChartNetwork();
  const fetcher=vi.fn((_url:URL,{signal}:{signal:AbortSignal})=>new Promise<Response>((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }));
  vi.stubGlobal('fetch',fetcher);
  const clients=Array.from({length:6},(_,i)=>new RestClient('https://test'+i+'.example',600,network));
  const jobs=Promise.allSettled(clients.map(client=>client.get('/chart',1,signal,{})));
  await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(2));
  network.setLocalOnly(true);
  expect((await jobs).every(result=>result.status==='rejected')).toBe(true);
  await expect(clients[0].get('/new',1,signal,{})).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(network.stats()).toMatchObject({active:0,queued:0,localOnly:true});
  network.setLocalOnly(false);
  vi.stubGlobal('fetch',async()=>Response.json(['resumed']));
  await expect(clients[2].get('/new',1,signal,{})).resolves.toEqual(['resumed']);
});

it('charges decoded bytes above the reservation against future starts',async()=>{
  vi.useFakeTimers();
  const network=new ChartNetwork();
  const fetcher=vi.fn(async()=>Response.json('x'.repeat(192*1024)));
  vi.stubGlobal('fetch',fetcher);
  await new RestClient('https://one.example',600,network).get('/price',1,signal,{});
  const next=new RestClient('https://two.example',600,network).get('/price',1,signal,{});
  await vi.advanceTimersByTimeAsync(900);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2500);
  await next;
  expect(fetcher).toHaveBeenCalledTimes(2);
});

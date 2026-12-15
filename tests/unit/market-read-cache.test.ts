import {expect,it,vi,afterEach} from 'vitest';
import {Store} from '../../apps/server/src/storage/store.ts';
import type {Pool} from 'pg';
afterEach(()=>vi.restoreAllMocks());

it('coalesces public panels only in flight and separates changed live observations',async()=>{
  const query=vi.fn(async()=>({rows:[]}));const store=new Store({query} as unknown as Pool);
  const args:Parameters<Store['loadChartPanels']>=['binance:usdt-perp:BTCUSDT',0,180000,60000,{oi:[],liq:[]}];
  await Promise.all(Array.from({length:16},()=>store.loadChartPanels(...args)));
  expect(query).toHaveBeenCalledTimes(2);
  expect(store.chartReadStats.joins).toBe(15);
  await store.loadChartPanels(...args);expect(query).toHaveBeenCalledTimes(4);
  await Promise.all([store.loadChartPanels(...args),store.loadChartPanels(args[0],0,180000,60000,
    {oi:[{time:100,base:'1',mark:'1',markAt:100}],liq:[]})]);
  expect(query).toHaveBeenCalledTimes(8);
});

it('shares market-bar reads, invalidates a write and does not cache private markers',async()=>{
  let version=1;
  const query=vi.fn(async(sql:string)=>({rows:sql.startsWith('SELECT value FROM bars')?[{value:{openAt:0,close:String(version)}}]:[]}));
  const store=new Store({query} as unknown as Pool);
  const results=await Promise.all(Array.from({length:20},()=>store.bars('id',180000,200)));
  expect(query).toHaveBeenCalledTimes(1);
  expect(results[0][0].close).toBe('1');
  version=2;
  await store.saveBars('id',[{openAt:0,open:'2',high:'2',low:'2',close:'2',turnover:'1',final:true,quality:'complete',revision:2}]);
  expect((await store.bars('id',180000,200))[0].close).toBe('2');
  const before=query.mock.calls.length;
  await Promise.all([store.markers('id',0,180000),store.markers('id',0,180000)]);
  expect(query.mock.calls.length-before).toBe(2);
});

it('retries failed market reads and separates ranges and instruments',async()=>{
  const query=vi.fn().mockRejectedValueOnce(Error('DB unavailable')).mockResolvedValue({rows:[]});
  const store=new Store({query} as unknown as Pool);
  await expect(store.bars('a',180000,20)).rejects.toThrow('DB unavailable');
  await store.bars('a',180000,20);
  await store.bars('a',180000,21);
  await store.bars('b',180000,20);
  expect(query).toHaveBeenCalledTimes(4);
});

it('expires successful bar reads so an external writer cannot leave a permanent stale result',async()=>{
  const clock=vi.spyOn(Date,'now').mockReturnValue(1000);
  const query=vi.fn().mockResolvedValue({rows:[]});const store=new Store({query} as unknown as Pool);
  await store.bars('a',180000,20);await store.bars('a',180000,20);
  expect(query).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(2001);await store.bars('a',180000,20);
  expect(query).toHaveBeenCalledTimes(2);
});

it('shares catalogue and watchlist reads but refreshes them after catalogue replacement',async()=>{
  const query=vi.fn().mockResolvedValue({rows:[]});
  const pool={query,connect:async()=>({query,release(){}})} as unknown as Pool;
  const store=new Store(pool);
  await Promise.all(Array.from({length:20},()=>store.watchlist('binance')));
  expect(query).toHaveBeenCalledTimes(1);
  await Promise.all(Array.from({length:20},()=>store.chartInstrument('binance:usdt-perp:BTCUSDT')));
  expect(query).toHaveBeenCalledTimes(2);
  query.mockImplementation(async(sql:string)=>({rows:sql.startsWith('SELECT count')?[{count:1}]:[]}));
  await store.saveInstruments('binance',[{id:'binance:usdt-perp:BTCUSDT',exchange:'binance',symbol:'BTCUSDT',
    base:'BTC',tickSize:'0.1',qtyStep:'0.001',price:'90000',turnover24h:'1000000',updatedAt:Date.now()}]);
  const before=query.mock.calls.length;
  await store.watchlist('binance');await store.chartInstrument('binance:usdt-perp:BTCUSDT');
  expect(query.mock.calls.length-before).toBe(2);
});

import {expect,it,vi} from 'vitest';
import type {Chart} from '../../packages/contracts/src/wire.ts';
import {fetchChartArchive} from '../../apps/web/src/features/chart/chart-data.ts';
import {clearRecentCharts,fetchRecentChart,readRecentChart,recentChartDepth} from '../../apps/web/src/features/chart/recent-chart.ts';

vi.mock('../../apps/web/src/features/chart/chart-data.ts',()=>({fetchChartArchive:vi.fn()}));

it('reuses a newly generated snapshot after a slow read within the same candle',async()=>{
  const id='binance:usdt-perp:WAITUSDT';
  vi.useFakeTimers();
  try{
    vi.setSystemTime(60000);
    const gate=Promise.withResolvers<Chart>();
    vi.mocked(fetchChartArchive).mockReturnValueOnce(gate.promise);
    const pending=fetchRecentChart(id,'1m');
    vi.setSystemTime(63000);
    gate.resolve({instrumentId:id,bars:[{openAt:60000}],history:{asOf:62999}} as Chart);
    const result=await pending;
    expect(await fetchRecentChart(id,'1m')).toBe(result);
    expect(fetchChartArchive).toHaveBeenCalledTimes(1);
    vi.setSystemTime(65000);
    expect(readRecentChart(id,'1m',undefined,true,2000)).toBeUndefined();
  }finally{vi.useRealTimers();vi.mocked(fetchChartArchive).mockReset();}
});

it('reuses the requested depth on daily charts and never serves a narrow window as a wider one',async()=>{
  const id='bybit:usdt-perp:DAYUSDT';
  const chart={instrumentId:id,bars:[{openAt:0}],history:{nextBefore:null}} as Chart;
  vi.mocked(fetchChartArchive).mockClear().mockResolvedValue(chart);
  await fetchRecentChart(id,'1d',undefined,true,undefined,250,251);
  await fetchRecentChart(id,'1d',undefined,true,undefined,250,251);
  await fetchRecentChart(id,'1d',undefined,true,undefined,500,501);
  expect(vi.mocked(fetchChartArchive).mock.calls.map(call=>[call[5],call[7]])).toEqual([[250,251],[500,501]]);
  vi.mocked(fetchChartArchive).mockReset();
});

it('shares a pending preload and keeps live history separate from the signal snapshot',async()=>{
  const id='binance:usdt-perp:BTCUSDT';
  const live={bars:[{openAt:60_000}],history:{nextBefore:null}} as Chart;
  const snapshot={bars:[{openAt:0}],history:{nextBefore:null}} as Chart;
  vi.mocked(fetchChartArchive).mockResolvedValueOnce(live).mockResolvedValueOnce(snapshot);
  const preload=fetchRecentChart(id,'1m');
  expect(fetchRecentChart(id,'1m')).toBe(preload);
  await preload;
  expect(readRecentChart(id,'1m')).toBe(live);
  expect(readRecentChart(id,'1m',60_000)).toBeUndefined();
  await fetchRecentChart(id,'1m',60_000);
  expect(readRecentChart(id,'1m',60_000)).toBe(snapshot);
  expect(fetchChartArchive).toHaveBeenCalledWith(id,undefined,expect.any(AbortSignal),'1m',60_000,recentChartDepth,true,undefined);
  expect(fetchChartArchive).toHaveBeenCalledTimes(2);
});

it('uses a panel chart for prices while leaving a price-only preload out of the inspector',async()=>{
  const id='bybit:usdt-perp:ETHUSDT';
  const chart={bars:[{openAt:300_000}],history:{nextBefore:null}} as Chart;
  vi.mocked(fetchChartArchive).mockResolvedValue(chart);
  await fetchRecentChart(id,'5m',undefined,false);
  expect(readRecentChart(id,'5m')).toBeUndefined();
  expect(readRecentChart(id,'5m',undefined,false)).toBe(chart);
  await fetchRecentChart(id,'5m');
  expect(readRecentChart(id,'5m')).toBe(chart);
});

it('never accepts a different instrument or a response from a previous login',async()=>{
  const id='binance:usdt-perp:LOGINUSDT';
  const chart={instrumentId:id,bars:[{openAt:0}]} as Chart;
  vi.mocked(fetchChartArchive).mockResolvedValueOnce({...chart,instrumentId:id+'2'});
  await expect(fetchRecentChart(id,'4h')).rejects.toThrow();
  const gate=Promise.withResolvers<Chart>();
  vi.mocked(fetchChartArchive).mockReturnValueOnce(gate.promise);
  const old=fetchRecentChart(id,'4h');
  clearRecentCharts();
  gate.resolve(chart);
  await expect(old).rejects.toThrow();
  expect(readRecentChart(id,'4h')).toBeUndefined();
});

it('ignores a late response after switching 1m → 1h → 1m',async()=>{
  const id='bybit:usdt-perp:FASTUSDT',first=new AbortController();
  const chart=(openAt:number)=>({instrumentId:id,bars:[{openAt}]}) as Chart;
  const old=Promise.withResolvers<Chart>();
  const hourly=chart(3_600_000),latest=chart(3_720_000);
  vi.mocked(fetchChartArchive).mockReturnValueOnce(old.promise).mockResolvedValueOnce(hourly).mockResolvedValueOnce(latest);
  const pending=fetchRecentChart(id,'1m',undefined,true,first.signal);
  first.abort();
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
  await fetchRecentChart(id,'1h');
  await fetchRecentChart(id,'1m');
  old.resolve(chart(60_000));
  await old.promise;
  expect(readRecentChart(id,'1m')).toBe(latest);
  expect(readRecentChart(id,'1h')).toBe(hourly);
});

it('cancels the shared archive only once its last visible reader leaves',async()=>{
  const id='binance:usdt-perp:VISIBLEUSDT',first=new AbortController(),second=new AbortController();
  const gate=Promise.withResolvers<Chart>();
  vi.mocked(fetchChartArchive).mockReturnValueOnce(gate.promise);
  const a=fetchRecentChart(id,'15m',undefined,true,first.signal);
  const b=fetchRecentChart(id,'15m',undefined,false,second.signal);
  const upstream=vi.mocked(fetchChartArchive).mock.calls.at(-1)![2]!;
  first.abort();
  await expect(a).rejects.toMatchObject({name:'AbortError'});
  expect(upstream.aborted).toBe(false);
  second.abort();
  await expect(b).rejects.toMatchObject({name:'AbortError'});
  expect(upstream.aborted).toBe(true);
  gate.resolve({bars:[]} as unknown as Chart);
});

import {expect,it,vi} from 'vitest';
import type {Chart} from '../../packages/contracts/src/wire.ts';
import {fetchChartArchive} from '../../apps/web/src/features/chart/chart-data.ts';
import {fetchRecentChart,readRecentChart,recentChartDepth} from '../../apps/web/src/features/chart/recent-chart.ts';

vi.mock('../../apps/web/src/features/chart/chart-data.ts',()=>({fetchChartArchive:vi.fn()}));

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
  expect(fetchChartArchive).toHaveBeenCalledWith(id,undefined,expect.any(AbortSignal),'1m',60_000,recentChartDepth,true);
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

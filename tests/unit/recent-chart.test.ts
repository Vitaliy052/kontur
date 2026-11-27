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
  expect(fetchChartArchive).toHaveBeenCalledWith(id,undefined,undefined,'1m',60_000,recentChartDepth,true);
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

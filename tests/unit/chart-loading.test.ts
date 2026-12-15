import {expect,it,vi} from 'vitest';
import {loadVisibleChart,retryDelay} from '../../apps/web/src/features/chart/chart-loading.ts';

it('queues the fifth visible chart per exchange and removes it when scrolled away',async()=>{
  const gate=Promise.withResolvers<void>(),signal=new AbortController().signal;
  const blocked=Array.from({length:4},()=>loadVisibleChart('binance:a',signal,vi.fn(),()=>gate.promise));
  const hidden=new AbortController(),status=vi.fn(),load=vi.fn(async()=>1);
  const fifth=loadVisibleChart('binance:b',hidden.signal,status,load);
  expect(status).toHaveBeenCalledWith('В очереди за свечами…');
  await loadVisibleChart('bybit:c',signal,vi.fn(),async()=>1);
  hidden.abort();
  await expect(fifth).rejects.toMatchObject({name:'AbortError'});
  const next=loadVisibleChart('binance:d',signal,status,load,true);
  expect(load).not.toHaveBeenCalled();
  gate.resolve();await Promise.all([...blocked,next]);
  expect(load).toHaveBeenCalledTimes(1);
  expect(status).toHaveBeenLastCalledWith('Повторяю запрос…');
  expect([1,2,3,4,5].map(retryDelay)).toEqual([1000,2000,4000,8000,8000]);
});

import {expect,it} from 'vitest';
import {visibleOrder} from '../../apps/web/src/features/screener/order.ts';

it('preserves pin positions, two distinct exchanges and the captured order while paused',()=>{
  const two=['binance:usdt-perp:BTCUSDT','bybit:usdt-perp:BTCUSDT'];
  const later='binance:usdt-perp:SOLUSDT';
  expect(visibleOrder(two,[later,two[1]],'all',4,null)).toEqual([...two,later]);
  expect(visibleOrder(two,[later,two[1]],'all',4,two)).toEqual(two);
  expect(visibleOrder(two,[later,two[1]],'bybit',4,null)).toEqual([two[1]]);
  const pins=['A','B','C','D'].map(x=>'binance:usdt-perp:'+x);
  expect(visibleOrder(pins,[later],'all',4,null)).toEqual(pins);
});

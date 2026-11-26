import {expect,it} from 'vitest';
import {visibleOrder,visibleSignals} from '../../apps/web/src/features/screener/order.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';

it('preserves pin positions, two distinct exchanges and the captured order while paused',()=>{
  const two=['binance:usdt-perp:BTCUSDT','bybit:usdt-perp:BTCUSDT'];
  const later='binance:usdt-perp:SOLUSDT';
  expect(visibleOrder(two,[later,two[1]],'all',4,null)).toEqual([...two,later]);
  expect(visibleOrder(two,[later,two[1]],'all',4,two)).toEqual(two);
  expect(visibleOrder(two,[later,two[1]],'bybit',4,null)).toEqual([two[1]]);
  const pins=['A','B','C','D'].map(x=>'binance:usdt-perp:'+x);
  expect(visibleOrder(pins,[later],'all',4,null)).toEqual(pins);
});

it('uses the latest visible rule per instrument while preserving signal order',()=>{
  const signal=(seq:number,instrumentId:string,ruleId:Signal['ruleId'])=>({seq,instrumentId,ruleId} as Signal);
  const rows=[signal(4,'a','volume'),signal(3,'b','drop_fast'),signal(2,'a','oi'),signal(1,'a','pump')];
  expect([...visibleSignals(rows,new Set(['volume','drop_fast'])).values()]).toEqual([rows[2]]);
  expect([...visibleSignals(rows,new Set()).values()]).toEqual(rows.slice(0,2));
});

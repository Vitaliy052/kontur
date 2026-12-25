import {it,expect} from 'vitest';
import {defaults,matches,matchesTrend} from '../../../apps/web/src/features/formations/filters.ts';
import type {Formation,Trend} from '../../../packages/contracts/src/formations.ts';

it('filters trends by the full move and shared liquidity independently of line geometry',()=>{
  const trend={instrument:'binance:usdt-perp:BTCUSDT',direction:'down',move:-10,change:-6,turnover24h:1e7,turnover15:5e4} as Trend;
  expect(matchesTrend(trend,{...defaults,move:10,side:'support',min:250})).toBe(true);
  expect(matchesTrend(trend,{...defaults,move:11})).toBe(false);
  expect(matchesTrend(trend,{...defaults,direction:'up'})).toBe(false);
  expect(matchesTrend(trend,{...defaults,venue:'bybit'})).toBe(false);
  expect(matchesTrend(trend,{...defaults,quarter:5e4+1})).toBe(false);
});

it('allows a turnover surge by default without bypassing venue, quarter or the 3M floor',()=>{
  const cys={instrument:'binance:usdt-perp:CYSUSDT',direction:'up',move:11.1,turnover24h:3011290,turnover15:603105} as Trend;
  const enabled=defaults;
  expect(matchesTrend(cys,{...defaults,surge:false})).toBe(false);
  expect(matchesTrend(cys,enabled)).toBe(true);
  expect(matchesTrend(cys,{...enabled,quarter:700000})).toBe(false);
  expect(matchesTrend(cys,{...enabled,venue:'bybit'})).toBe(false);
  for(const turnover24h of [null,2999999,7000000])expect(matchesTrend({...cys,turnover24h},enabled)).toBe(false);
});
it('applies venue, side, liquidity, age and price gap to both stages, score and touches only to formed',()=>{
  const base={instrument:'binance:usdt-perp:BTCUSDT',line:{side:'support'},age:15,distance:1,turnover24h:10_000_000,
    turnover15:50_000,stage:'formed',contacts:[{},{},{}],score:80} as Formation;
  const early={...base,stage:'approach',contacts:base.contacts.slice(0,2),score:null} as const;
  for(const item of [base,early]){
    expect(matches(item,defaults)).toBe(true);
    expect(matches(item,{...defaults,venue:'bybit'})).toBe(false);
    expect(matches(item,{...defaults,side:'resistance'})).toBe(false);
    expect(matches({...item,age:361},defaults)).toBe(false);
    expect(matches({...item,turnover24h:null},defaults)).toBe(false);
    expect(matches({...item,turnover15:49999},defaults)).toBe(false);
    expect(matches({...item,distance:1.01},defaults)).toBe(false);
  }
  expect(matches(early,{...defaults,contacts:5,score:95})).toBe(true);
  expect(matches(base,{...defaults,contacts:4})).toBe(false);
  expect(matches(base,{...defaults,score:81})).toBe(false);
});

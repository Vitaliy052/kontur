import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {binanceFunding,binanceLiquidation,binanceOi,binanceOiHistory} from '../../apps/server/src/exchanges/binance/auxiliary.ts';
const sample=JSON.parse(readFileSync('tests/fixtures/binance/public-samples.json','utf8'));
const liq=JSON.parse(readFileSync('tests/fixtures/binance/liquidation-documented.json','utf8')).frame;
it('keeps a signed funding fraction and next settlement timestamp',()=>{
  expect([...binanceFunding([
    {symbol:'BTCUSDT',lastFundingRate:'-0.000207',nextFundingTime:1795622400000},
    {symbol:'ETHUSDT',lastFundingRate:'0.0001',nextFundingTime:0},
  ])]).toEqual([['BTCUSDT',{rate:-0.000207,nextAt:1795622400000}]]);
});
it('counts Binance SELL as a liquidated long, using actual cumulative size and execution price',()=>{
  expect(binanceLiquidation({...liq,o:{...liq.o,q:'10',p:'100000'}},liq.E)).toMatchObject({priceBasis:'execution',point:{long:'138.74',short:'0'}});
  expect(binanceLiquidation({...liq,st:2},liq.E)).toBeNull();
  expect(binanceLiquidation({...liq,o:{...liq.o,ap:'0'}},liq.E)).toBeNull();
});
it('keeps exchange OI time and genuine historical spacing',()=>{
  const {time,openInterest}=sample.rest.oi.body;
  expect(binanceOi(sample.rest.oi.body,'BTCUSDT',time+100)).toMatchObject({eventAt:time,point:{base:openInterest,mark:null}});
  const rows=[{symbol:'BTCUSDT',timestamp:time,sumOpenInterest:'125000'},{symbol:'BTCUSDT',timestamp:time+300000,sumOpenInterest:'130000'}];
  expect(binanceOiHistory(rows,'BTCUSDT',time+300001).map(p=>p.time)).toEqual([time,time+300000]);
});

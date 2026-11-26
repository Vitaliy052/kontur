import {expect,it} from 'vitest';
import type {Bar} from '../../packages/contracts/src/market.ts';
import {btcCorrelation,natr5m} from '../../apps/server/src/market/instrument-metrics.ts';

const step=300_000;
const bar=(index:number,high='110',final=true):Bar=>({
  openAt:index*step,open:'100',high,low:'90',close:'100',turnover:'0',final,revision:0,quality:'complete',
});

it('correlates matched 5m returns and requires sufficient shared history',()=>{
  const before=289*step;
  const bitcoin=Array.from({length:289},(_,i)=>({...bar(i),close:String(100+(i%2)*10+i/4)}));
  const correlated=bitcoin.map(candle=>({...candle,close:String(Number(candle.close)*2)}));
  const inverse=bitcoin.map(candle=>({...candle,close:String(1/Number(candle.close))}));
  expect(btcCorrelation(correlated,bitcoin,before)).toBeCloseTo(1);
  expect(btcCorrelation(inverse,bitcoin,before)).toBeCloseTo(-1);
  expect(btcCorrelation(correlated.slice(100),bitcoin,before)).toBeNull();
  expect(btcCorrelation(bitcoin.map(candle=>({...candle,close:'1'})),bitcoin,before)).toBeNull();
});

it('uses completed 5m candles, a prior close and Wilder smoothing for NATR 14',()=>{
  const bars=Array.from({length:15},(_,i)=>bar(i));
  expect(natr5m(bars.slice(1),15*step)).toBeNull();
  expect(natr5m(bars,15*step)).toBeCloseTo(20);
  expect(natr5m([...bars,bar(15,'124'),bar(16,'999',false)],16*step)).toBeCloseTo(21);
  expect(natr5m(bars.filter((_,i)=>i!==4),15*step)).toBeNull();
  expect(natr5m(bars,16*step)).toBeNull();
});

import {expect,it,vi} from 'vitest';
import type {Bar} from '../../packages/contracts/src/market.ts';
import {btcCorrelation,natr5m,createInstrumentMetrics} from '../../apps/server/src/market/instrument-metrics.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';

it('stops abandoned card metrics while preserving BTC and funding shared with another card',async()=>{
  const store={chartInstrument:async()=>({status:'trading'})} as unknown as Store;
  const seen=new Map<string,AbortSignal>();
  const gate=Promise.withResolvers<void>();
  const metrics=createInstrumentMetrics(store,async(id,_before,_limit,_frame,signal)=>{
    seen.set(id,signal!);await gate.promise;return [];
  },async(_exchange,signal)=>{
    seen.set('funding',signal);await gate.promise;return new Map();
  });
  const ab=new AbortController(),cd=new AbortController();
  const queries=[metrics('bybit:usdt-perp:ETHUSDT',ab.signal),metrics('bybit:usdt-perp:BTCUSDT',cd.signal)];
  try{
    await vi.waitFor(()=>expect(seen.size).toBe(3));
    ab.abort();
    expect(seen.get('bybit:usdt-perp:ETHUSDT')?.aborted).toBe(true);
    expect(seen.get('bybit:usdt-perp:BTCUSDT')?.aborted).toBe(false);
    expect(seen.get('funding')?.aborted).toBe(false);
    cd.abort();
    expect([...seen.values()].every(s=>s.aborted)).toBe(true);
  }finally{gate.resolve();await Promise.all(queries);}
});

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

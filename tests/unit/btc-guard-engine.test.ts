import {expect,it,vi} from 'vitest';
import {Engine} from '../../apps/server/src/market/engine.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';
import type {Candidate} from '../../packages/contracts/src/wire.ts';
import {epoch,history,only,trade,instrument,scenario} from '../../tools/replay/scaling-fixtures.ts';
import {CandleSeries} from '../../apps/server/src/market/candles.ts';
import {createPump} from '../../apps/server/src/rules/pump.ts';
import {profile} from '../../packages/contracts/src/profile.ts';

const btc='binance:usdt-perp:BTCUSDT';
function fixture() {
  const committed:Candidate[]=[];
  let alerts=0;
  const store={saveBars:async()=>{},commit:async(c:Candidate)=>{committed.push(c);return null;},setActive:async()=>{}} as unknown as Store;
  const value=only('volume');Object.assign(value.volume,{bars:2,minimum:'0',multiplier:'2',cooldownSec:0});
  const engine=new Engine(store,{version:1,effectiveAt:epoch,value},{publishBar(){},publishSignal(){},publishStatus(){}});
  for(const id of [instrument,btc,'bybit:usdt-perp:ALTUSDT']) engine.seed(id,history().map(b=>({...b,turnover:'100'})),epoch);
  engine.priceAlerts={observe:async()=>{alerts++;},reset(){}} as unknown as Engine['priceAlerts'];
  return {engine,committed,get alerts(){return alerts;}};
}
async function shock(engine:Engine) {
  for(let t=0;t<=60_000;t+=1000) await engine.observe({...trade(t,t===60_000?'101':'100'),instrumentId:btc});
}
it('suppresses an alt volume episode before commit, while BTC, other venue and price alerts continue',async()=>{
  const f=fixture();
  try {
    await shock(f.engine);
    await f.engine.observe(trade(61_000,'100','200'));
    await f.engine.observe({...trade(62_000,'101','200'),instrumentId:btc});
    await f.engine.observe({...trade(63_000,'100','200'),instrumentId:'bybit:usdt-perp:ALTUSDT'});
    expect(f.committed.map(c=>c.instrumentId)).toEqual([btc,'bybit:usdt-perp:ALTUSDT']);
    expect(f.alerts).toBe(64);
    await f.engine.observe(trade(243_000,'100','400'));
    expect(f.committed.filter(c=>c.instrumentId===instrument)).toHaveLength(1); // new candle, not queued old episode
  }finally{f.engine.clearOutput();}
});
it('consumes suppressed price episodes without emitting them when the guard expires',async()=>{
  const f=fixture(); const value=only('price_fast');Object.assign(value.price_fast,{windowSec:60,referenceAgeSec:5,percent:'3'});
  f.engine.settings.value=value;
  try {
    await f.engine.observe(trade(0,'100'));
    await shock(f.engine);
    await f.engine.observe(trade(60_000,'103'));
    await f.engine.observe(trade(120_000,'106.09'));
    await f.engine.observe(trade(180_000,'109.2727'));
    await f.engine.observe(trade(240_000,'112.550881'));
    expect(f.committed).toHaveLength(0);
  }finally{f.engine.clearOutput();}
});
it.each(['oi','liq','pump'] as const)('suppresses a new %s episode before chart snapshots or storage commits',async rule=>{
  const f=fixture(),s=scenario(rule);f.engine.settings.value=s.value;
  try {
    for(const input of s.events.filter(e=>e.eventAt<epoch+s.offset)) await f.engine.observe(input);
    for(let t=s.offset-60_000;t<=s.offset;t+=1000) await f.engine.observe({...trade(t,t===s.offset?'101':'100'),instrumentId:btc});
    const snapshots=vi.spyOn(CandleSeries.prototype,'chart');
    try {
      for(const input of s.events.filter(e=>e.eventAt>=epoch+s.offset)) await f.engine.observe(input);
      expect(f.committed).toHaveLength(0);
      expect(snapshots).not.toHaveBeenCalled();
      expect(f.engine.btcGuardStatus().exchanges.binance.suppressed).toBe(1);
    } finally {snapshots.mockRestore();}
  }finally{f.engine.clearOutput();}
});
it('continues tracking an already open pump during the pause',async()=>{
  const f=fixture(),saved:unknown[]=[];
  Object.assign(f.engine.store,{latest:async()=>({cursor:0,signals:[]}),
    openPumps:async()=>[createPump('open-pump',instrument,epoch,'100','130',profile.pump)],
    savePump:async(p:unknown)=>{saved.push(p);}});
  try {
    await f.engine.recover();await shock(f.engine);
    await f.engine.observe(trade(61_000,'150'));
    expect(saved).toContainEqual(expect.objectContaining({id:'open-pump',peak:'150'}));
    expect(f.committed).toHaveLength(0);
  }finally{f.engine.clearOutput();}
});
it('drops BTC coverage when its subscription is removed',async()=>{
  const f=fixture();
  try {
    for(let t=0;t<60_000;t+=1000) await f.engine.observe({...trade(t,'100'),instrumentId:btc});
    f.engine.drop(btc);
    await f.engine.observe({...trade(60_000,'102'),instrumentId:btc});
    await f.engine.observe(trade(61_000,'100','200'));
    expect(f.committed.map(c=>c.instrumentId)).toEqual([instrument]);
  }finally{f.engine.clearOutput();}
});

import {expect,it} from 'vitest';
import {PriceWindow,priceEvidence} from '../../apps/server/src/rules/price.ts';
import {oiEvidence} from '../../apps/server/src/rules/oi.ts';
import {liquidationEvidence} from '../../apps/server/src/rules/liquidations.ts';
import {pumpEvidence,trackPump,createPump} from '../../apps/server/src/rules/pump.ts';
import {profile,settingsSchema} from '../../packages/contracts/src/settings.ts';

it('accepts stored pump profiles without propagating the obsolete recheck field',()=>{
  expect(settingsSchema.parse({...profile,pump:{...profile.pump,recheckSec:60}}).pump).toEqual(profile.pump);
  expect(profile.pump).not.toHaveProperty('recheckSec');
});
const time=1800000;
const point=(base:string,at=time,mark='20')=>({time:at,base,mark,markAt:at});
it('detects exactly 3% in a complete minute and suppresses the same move across a transport gap',()=>{
  const window=new PriceWindow();
  window.add(time,'100');
  window.add(time+60_000,'103');
  expect(priceEvidence(window,time+60_000,'103',time,profile.price_fast,false)).toMatchObject({percent:'3'});
  expect(priceEvidence(window,time+60_000,'103',time+1000,profile.price_fast,false)).toBeNull();
  expect(priceEvidence(window,time+60_000,'97',time,profile.drop_fast,true)).toMatchObject({percent:'-3'});
});
it('uses growth in net base quantity and fresh mark, allowing exact OI boundary',()=>{
  const base=point('125000',time-900000);
  expect(oiEvidence(point('130000'),base,time,profile.oi,[])).toMatchObject({percent:'4',deltaUsdt:'100000'});
  expect(oiEvidence(point('125000',time,'40'),base,time,profile.oi,[])).toBeNull();
  expect(oiEvidence({...point('130000'),markAt:time-90_001},base,time,profile.oi,[])).toBeNull();
  expect(oiEvidence(point('130000'),base,time,{...profile.oi,multiplier:'1'},[])).toBeNull();
});
it('sums both liquidation sides once and honors disabled filters',()=>{
  const rows=[{time:time-1,long:'9000',short:'0'},{time,long:'0',short:'6000'}];
  const range={low:'100',high:'102'};
  expect(liquidationEvidence(rows,point('375000'),range,time,time-180000,profile.liq)).toMatchObject({total:'15000',oiPercent:'0.2',rangePercent:'2'});
  expect(liquidationEvidence(rows,null,range,time,time-180000,profile.liq)).toBeNull();
  expect(liquidationEvidence(rows,null,null,time,time-180000,{...profile.liq,oiPercent:'0',rangePercent:'0'})).not.toBeNull();
  expect(liquidationEvidence(rows,null,null,time,time-180000,{...profile.liq,minimum:'0',oiPercent:'0',rangePercent:'0'})).toBeNull();
  expect(liquidationEvidence(rows,point('375000'),range,time,time-179999,profile.liq)).toBeNull();
});
it('excludes trades preceding the exact range boundary in the same second',()=>{
  const prices=new PriceWindow();
  prices.add(time+100,'100');
  prices.add(time+900,'102');
  prices.add(time+300300,'102');
  expect(prices.range(time+500,time+300500)).toEqual({low:'102',high:'102'});
  expect(prices.range(time+300,time+300500)).toEqual({low:'102',high:'102'});
});
it('checks pump volume, price and OI then closes a persisted episode exactly at its pullback',()=>{
  const evidence=pumpEvidence({at:time,price:'130',reference:'100',currentOi:point('515000',time,'20'),referenceOi:point('500000',time-3600000),
    volume:'60000',baseline:'20000'},profile.pump,90);
  expect(evidence).toMatchObject({percent:'30',volumeMultiple:'3',oiPercent:'3'});
  const opened=createPump('id','binance:usdt-perp:BTCUSDT',time,'100','130',profile.pump);
  const peak=trackPump(opened,'150',time+1000);
  expect(peak.peak).toBe('150');
  const restored=JSON.parse(JSON.stringify(peak));
  expect(trackPump(restored,'136',time+2000).closedAt).toBeNull();
  const closed=trackPump(restored,'135',time+3000);
  expect(closed).toMatchObject({closedAt:time+3000,reason:'pullback',coolUntil:time+3000+1800000});
  expect(trackPump(closed,'100',time+4000)).toEqual(closed);
});

it('retains both extremes when querying narrower windows first',()=>{
  const prices=new PriceWindow();
  prices.add(time,'90');prices.add(time+1,'110');prices.add(time+2,'101');
  expect(prices.range(time+2,time+2)).toEqual({low:'101',high:'101'});
  expect(prices.range(time,time+2)).toEqual({low:'90',high:'110'});
  prices.add(time+300001,'102');
  expect(prices.range(time,time+300001)).toBeNull();
});

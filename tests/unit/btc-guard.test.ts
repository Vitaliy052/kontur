import {expect,it} from 'vitest';
import {BtcGuard} from '../../apps/server/src/market/btc-guard.ts';
import {defaultBtcGuard} from '../../packages/contracts/src/btc-guard.ts';
import {settingsSchema} from '../../packages/contracts/src/settings.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {epoch,trade,instrument} from '../../tools/replay/scaling-fixtures.ts';
const btc=(t:number,price='100')=>({...trade(t,price),instrumentId:'binance:usdt-perp:BTCUSDT'});
function warm(g:BtcGuard,until=59_000) {for(let t=0;t<=until;t+=1000) g.observe(btc(t));}
it.each(['101','99'])('requires a full live minute and pauses on absolute boundary %s',price=>{
  const g=new BtcGuard();warm(g);g.observe(btc(59_999,price));
  expect(g.blocked(instrument,epoch+60_000)).toBe(false);
  g.observe(btc(60_000,price));
  expect(g.status(epoch+60_001).exchanges.binance).toMatchObject({state:'paused',pausedUntil:epoch+240_001});
  expect(g.blocked(instrument,epoch+240_001)).toBe(false);
  expect(g.blocked('bybit:usdt-perp:SOLUSDT',epoch+60_001)).toBe(false);
  expect(g.blocked('binance:usdt-perp:BTCUSDT',epoch+60_001)).toBe(false);
});
it('does not manufacture coverage from two distant ticks, old ticks or replay delivery lag',()=>{
  const g=new BtcGuard();g.observe(btc(0));g.observe(btc(60_000,'102'));
  expect(g.status(epoch+60_001).exchanges.binance.state).toBe('warming');
  g.observe(btc(0,'90'));
  for(let t=61_000;t<=120_000;t+=1000) g.observe(btc(t,'102'));
  const stale=btc(121_000,'110');stale.receivedAt+=20_000;g.observe(stale);
  expect(g.blocked(instrument,epoch+121_001)).toBe(false);
  expect(g.status(epoch+130_000).exchanges.binance.state).toBe('unavailable');
});
it('resets coverage on explicit gaps but preserves an already active pause',()=>{
  const g=new BtcGuard();warm(g);g.observe(btc(60_000,'101'));g.reset('binance',epoch+61_000);
  expect(g.status(epoch+62_000).exchanges.binance.state).toBe('paused');
  g.observe(btc(60_999,'120'));g.observe(btc(62_000,'120'));
  expect(g.status(epoch+240_002).exchanges.binance).toMatchObject({state:'unavailable',pausedUntil:null});
});
it('does not trigger from a fresh exchange timestamp stuck in the server queue',()=>{
  const g=new BtcGuard();warm(g);
  g.observe({...btc(60_000,'102'),receivedMono:performance.now()-6000});
  expect(g.blocked(instrument,epoch+60_001)).toBe(false);
});
it('applies configurable thresholds and disable immediately without changing the caller config',()=>{
  const config={...defaultBtcGuard,percent:'2'};const g=new BtcGuard(config);warm(g);g.observe(btc(60_000,'101'));
  expect(g.status(epoch+60_001).exchanges.binance.state).toBe('ready');
  g.observe(btc(61_000,'102'));expect(g.blocked(instrument,epoch+61_001)).toBe(true);
  g.configure({...config,enabled:false});expect(g.blocked(instrument,epoch+61_001)).toBe(false);
  expect(g.status(epoch+61_001).exchanges.binance.state).toBe('disabled');
  expect(config.enabled).toBe(true);
});
it('accepts old saved settings and bounds user-configured guard parameters',()=>{
  expect(settingsSchema.safeParse(profile).success).toBe(true);
  expect(settingsSchema.safeParse({...profile,btcGuard:defaultBtcGuard}).success).toBe(true);
  for(const invalid of [{percent:'0'},{percent:'101'},{windowSec:0},{windowSec:3601},{pauseSec:0},{pauseSec:86401}])
    expect(settingsSchema.safeParse({...profile,btcGuard:{...defaultBtcGuard,...invalid}}).success).toBe(false);
});

import {expect,it} from 'vitest';
import {RuleState} from '../../apps/server/src/market/rule-state.ts';
import {manageStream} from '../../apps/server/src/exchanges/handover.ts';
import type {MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';
import {createPump,type PumpEpisode} from '../../apps/server/src/rules/pump.ts';
import {replayTrace} from '../../tools/replay/session.ts';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {epoch,instrument,history,only,trade} from '../../tools/replay/scaling-fixtures.ts';

it('warms liquidation coverage after a handover loses auxiliary messages while preserving price and OI',async()=>{
  const at=1_800_000,id='binance:usdt-perp:BTCUSDT';
  const settings=structuredClone(profile);
  Object.assign(settings.liq,{minimum:'15000',oiPercent:'0',rangePercent:'2'});
  const state=new RuleState(at-3600000,[{time:at,base:'1000',mark:'100',markAt:at}]);
  const trade=(time:number,price='102'):MarketObservation=>({kind:'trade',instrumentId:id,eventAt:time,receivedAt:time,
    tradeId:String(time),price,qtyBase:'1',quoteTurnover:'100',source:'aggTrade',quality:'complete'});
  const liq=(time:number):MarketObservation=>({kind:'liquidation',instrumentId:id,eventAt:time,receivedAt:time,
    point:{time,long:'15000',short:'0'}});
  state.consume(trade(at-60000,'100'),settings);
  state.consume(trade(at),settings);
  const sockets:{accept():void;deliver(event:MarketObservation):void}[]=[];
  const stream=manageStream((_ids,deliver)=>{
    let accept!:()=>void,finish!:(reason:string)=>void;
    const ready=new Promise<void>(resolve=>{accept=resolve;});
    const done=new Promise<string>(resolve=>{finish=resolve;});
    sockets.push({accept,deliver});
    return {ready,done,close:()=>finish('closed')};
  },['BTCUSDT'],event=>state.consume(event,settings));
  try {
    sockets[0].accept();await stream.ready;
    const replacement=stream.replace(['BTCUSDT'],()=>state.resetLiquidations(at+1));
    sockets[1].accept();
    sockets[1].deliver(liq(at)); // Candidate auxiliary data is intentionally discarded.
    sockets[1].deliver(trade(at+1));
    expect(await replacement).toBe(true);
    sockets[1].deliver(liq(at+2));
    expect(state.ready('liq',settings)).toBe(false);
    expect(state.liquidationDecision(at+2,settings)).toBeUndefined();
    expect(state.ready('price_fast',settings)).toBe(true);
    expect(state.oi.last()?.base).toBe('1000');
    // Historical panel remains visible, but cannot prove the rolling detector window.
    expect(state.panels(at,at+60000).liq).toHaveLength(1);
    expect(state.liquidationDecision(at+180001,settings)).toMatchObject({total:'15000',rangePercent:'2'});
  }finally{stream.close();}
});

it('preserves a running pump and price readiness when Engine resets only liquidations',async()=>{
  const value=only('price_fast'),saved:PumpEpisode[]=[];
  value.price_fast.percent='1000';
  const store={latest:async()=>({cursor:0}),openPumps:async()=>[createPump('p',instrument,epoch,'100','130',profile.pump)],
    saveBars:async()=>{},savePump:async(p:PumpEpisode)=>{saved.push(p);}} as unknown as Store;
  const engine=new Engine(store,{version:1,effectiveAt:epoch,value},{publishBar(){},publishSignal(){},publishStatus(){}});
  try {
    await engine.recover();engine.seed(instrument,history(),epoch);
    await engine.observe(trade(0,'130','1','start'));
    await engine.observe(trade(60000,'130','1','ready'));
    expect(engine.readiness('binance').price_fast).toBe(1);
    await engine.resetLiquidations('binance',epoch+60001,[instrument]);
    expect(engine.readiness('binance').price_fast).toBe(1);
    await engine.observe(trade(60002,'150','1','peak'));
    await engine.observe(trade(60003,'135','1','close'));
    expect(saved.at(-1)).toMatchObject({id:'p',peak:'150',closedAt:epoch+60003,reason:'pullback'});
  }finally{engine.clearOutput();}
});

it.each([{scope:'liq' as const,ready:1},{scope:undefined,ready:0}])(
  'replays gap scope $scope with price readiness $ready, retaining old recordings',async({scope,ready})=>{
    const directory=await mkdtemp(join(tmpdir(),'kontur-liq-replay-'));
    const value=only('price_fast');value.price_fast.percent='1000';
    const settings={version:1,effectiveAt:epoch,value};
    const store={saveBars:async()=>{},activeRules:async()=>[],loadPanels:async()=>({oi:[],liq:[]}),
      savePanels:async()=>{},feed:async()=>[]} as unknown as Store;
    const engine=new Engine(store,settings,{publishBar(){},publishSignal(){},publishStatus(){}});
    const rows=[{kind:'profile',at:epoch,settings},
      {kind:'seed',at:epoch,id:instrument,observedAt:epoch,bars:history(),oi:[],scanning:true},
      ...[trade(0,'100','1','first'),trade(60000,'100','1','last')].map(event=>({kind:'input',at:event.receivedAt,event})),
      {kind:'gap',at:epoch+60002,exchange:'binance',ids:[instrument],scope},
      {kind:'finish',at:epoch+60003,reason:'shutdown'}];
    try {
      const path=join(directory,'market.ndjson');
      await writeFile(path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
      await replayTrace(engine,path,Infinity);
      expect(engine.readiness('binance').price_fast).toBe(ready);
    }finally{engine.clearOutput();await rm(directory,{recursive:true});}
  });

import {expect,it,vi} from 'vitest';
import type {Pool} from 'pg';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {PriceAlertService} from '../../apps/server/src/price-alerts/service.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Trade} from '../../packages/contracts/src/market.ts';

const id='binance:usdt-perp:ETHUSDT',t=18000000;
const trade=(eventAt:number,instrumentId=id):Trade=>({kind:'trade',instrumentId,source:'aggTrade',quality:'complete',
  eventAt,receivedAt:eventAt,tradeId:String(eventAt),price:'1',qtyBase:'1',quoteTurnover:'1'});

it.each(['saveBars','snapshot','create'])('keeps processing trades during blocked %s',async operation=>{
  const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  const block=async()=>{started.resolve();await gate.promise;};
  const query=vi.fn(async(sql:string)=>{
    if(sql.includes('price_alert_events')||operation==='saveBars')await block();
    return {rows:[]};
  });
  const pool={query,connect:async()=>{await block();throw Error('offline');}} as unknown as Pool;
  const engine=new Engine(new Store(pool),{version:1,effectiveAt:t,value:profile},{publishBar(){},publishSignal(){},publishStatus(){}});
  engine.seed(id,[],t);engine.setScanning(id,false);
  const service=engine.priceAlerts=new PriceAlertService(pool);
  const observed=vi.spyOn(service,'observe');
  await engine.trade(trade(t));
  const reader=operation==='snapshot'?service.snapshot():operation==='create'?service.create({instrumentId:id,price:'5'}).catch(()=>{}):undefined;
  const close=engine.trade(trade(t+180000));
  try {
    await started.promise;
    const next=engine.trade(trade(t+180001,'bybit:usdt-perp:BTCUSDT'));
    await new Promise(resolve=>setImmediate(resolve));
    expect(engine.lastStreamAt.bybit).toBe(t+180001);
    expect(observed.mock.calls.map(([trade])=>trade.instrumentId)).toEqual(operation==='create'?[id]:[]);
    if(operation==='snapshot')await service.observe(trade(t+180002));
    await Promise.all([close,next]);
  } finally {gate.resolve();await reader;await engine.drainWrites();engine.clearOutput();}
});

const closed={openAt:t,open:'1',high:'2',low:'1',close:'2',turnover:'1',revision:2,final:true,quality:'complete' as const};

it('writes Bybit candles while a Binance candle is blocked',async()=>{
  const gate=Promise.withResolvers<void>(),calls:string[]=[];
  const store=new Store({query:async(_sql:string,params:string[])=>{
    calls.push(params[0]);
    if(params[0]===id)await gate.promise;
  }} as unknown as Pool);
  const other='bybit:usdt-perp:ETHUSDT';
  const saves=[store.saveBars(id,[closed],true),store.saveBars(other,[closed],true)];
  try{
    await new Promise(resolve=>setImmediate(resolve));
    expect(calls).toEqual([id,other]);
  }finally{gate.resolve();await Promise.all(saves);}
});

it('bounds queries at a simultaneous candle close and retries a transient batch failure once',async()=>{
  const query=vi.fn().mockRejectedValueOnce(Error('temporary')).mockResolvedValue({});
  const store=new Store({query} as unknown as Pool);
  await Promise.all(Array.from({length:256},(_,i)=>store.saveBars('binance:usdt-perp:T'+i+'USDT',[closed],true)));
  expect(query).toHaveBeenCalledTimes(5);
  expect(query.mock.calls[0]).toEqual(query.mock.calls[1]);
});

it('retries the frozen bar before a repair and drains writes on shutdown',async()=>{
  const gate=Promise.withResolvers<void>();
  const payloads:string[]=[];
  const store=new Store({query:async(_sql:string,params:string[])=>{
    payloads.push(JSON.parse(params[1])[0].close);
    if(payloads.length===1){await gate.promise;throw Error('transient');}
  }} as unknown as Pool);
  const engine=new Engine(store,{version:1,effectiveAt:t,value:profile},{publishBar(){},publishSignal(){},publishStatus(){}});
  engine.seed(id,[],t);engine.setScanning(id,false);
  try {
    await engine.trade(trade(t));await engine.trade(trade(t+180000));
    const repair=engine.restoreBars(id,[{openAt:t,open:'1',high:'2',low:'1',close:'2',turnover:'1',revision:2,final:true,quality:'complete'}]);
    await engine.trade(trade(t+180001,'bybit:usdt-perp:BTCUSDT'));
    expect(engine.lastStreamAt.bybit).toBe(t+180001);
    const drained=vi.fn(),done=engine.drainWrites().then(drained);
    await new Promise(resolve=>setImmediate(resolve));
    expect(payloads).toEqual(['1']);expect(drained).not.toHaveBeenCalled();
    gate.resolve();await Promise.all([repair,done]);
    expect(payloads).toEqual(['1','1','2']);
  } finally {gate.resolve();engine.clearOutput();}
});

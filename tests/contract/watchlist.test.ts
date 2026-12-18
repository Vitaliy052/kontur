import Fastify from 'fastify';
import {expect,it,vi} from 'vitest';
import {registerWatchlistRoutes} from '../../apps/server/src/api/watchlist.ts';
import type {Adapter} from '../../apps/server/src/exchanges/adapter.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';
import {binanceCatalog} from '../../apps/server/src/exchanges/binance/normalize.ts';
import {instrumentId} from '../../packages/contracts/src/market.ts';
import type {Bar,Instrument} from '../../packages/contracts/src/market.ts';

it('extracts exchange deal counts and the 24-hour trading range without estimating missing values',()=>{
  const instrument={
    symbol:'BTCUSDT',baseAsset:'BTC',marginAsset:'USDT',quoteAsset:'USDT',contractType:'PERPETUAL',status:'TRADING',underlyingType:'COIN',
    filters:[{filterType:'PRICE_FILTER',tickSize:'0.1'},{filterType:'LOT_SIZE',stepSize:'0.001'}],
  };
  const ticker={symbol:'BTCUSDT',lastPrice:'108',quoteVolume:'1000',count:17,lowPrice:'100',highPrice:'125'};
  const [row]=binanceCatalog([instrument],[ticker],1);
  expect(row.trades24h).toBe(17);
  expect(row.volatility24h).toBeCloseTo(25);
  expect(binanceCatalog([instrument],[],1)[0]).toMatchObject({trades24h:null,volatility24h:null});
});

it('returns quote turnover for the last 24 hours alongside watchlist metrics',async()=>{
  const app=Fastify();
  const adapter={} as Adapter;
  const store={watchlist:async()=>[
    {id:instrumentId('binance','BTCUSDT'),turnover24h:'5320000.75'},
    {id:instrumentId('binance','ETHUSDT'),turnover24h:null},
  ]} as unknown as Store;
  registerWatchlistRoutes(app,store,{binance:adapter,bybit:adapter},new AbortController().signal);
  try{
    const response=await app.inject('/api/watchlist?exchange=binance');
    expect(response.json()).toMatchObject([{turnover24h:'5320000.75'},{turnover24h:null}]);
  }finally{await app.close();}
});

it('drops an abandoned chart OI request before its deadline',async()=>{
  const app=Fastify();
  const started=Promise.withResolvers<AbortSignal>();
  const gate=Promise.withResolvers<[]>();
  const adapter={loadOiHistory:(_symbol:string,_before:number,_limit:number,signal:AbortSignal)=>{
    started.resolve(signal);
    return gate.promise;
  }} as unknown as Adapter;
  const store={chartInstrument:async()=>({status:'trading'})} as unknown as Store;
  registerWatchlistRoutes(app,store,{binance:adapter,bybit:adapter},new AbortController().signal,async()=>[]);
  const url=await app.listen({host:'127.0.0.1',port:0});
  const client=new AbortController();
  try{
    const request=fetch(url+'/api/chart-oi?instrumentId=binance:usdt-perp:BTCUSDT&frame=5m&from=1000',{signal:client.signal});
    const upstream=await started.promise;
    client.abort();
    await expect(request).rejects.toMatchObject({name:'AbortError'});
    await vi.waitFor(()=>expect(upstream.aborted).toBe(true));
  }finally{gate.resolve([]);await app.close();}
});

it('requests coarser real OI snapshots for a wider chart and preserves the exclusive cutoff',async()=>{
  const app=Fastify();
  const before=Date.UTC(2026,10,26);
  const from=before-30*86400_000;
  const near=before-4*3600_000;
  const point=(time:number)=>({time,base:'100',mark:null,markAt:null});
  const loadOiHistory=vi.fn().mockResolvedValue([point(from-1),point(near),point(before)]);
  const adapter={loadOiHistory} as unknown as Adapter;
  const store={chartInstrument:async()=>({status:'trading'})} as unknown as Store;
  registerWatchlistRoutes(app,store,{binance:adapter,bybit:adapter},new AbortController().signal,async()=>[]);
  try{
    const query=new URLSearchParams({instrumentId:'binance:usdt-perp:BTCUSDT',frame:'4h',from:String(from),before:String(before)});
    const response=await app.inject('/api/chart-oi?'+query);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([point(near)]);
    expect(loadOiHistory).toHaveBeenCalledWith('BTCUSDT',near+1,181,expect.any(AbortSignal),'4h');
    await app.inject('/api/chart-oi?'+query);
    expect(loadOiHistory).toHaveBeenCalledOnce();
  }finally{await app.close();}
});

it('keeps catalogue reads local and limits NATR to explicit visible ids unless the market scan is enabled',async()=>{
  const app=Fastify(),adapter={} as Adapter;
  const rows=Array.from({length:510},(_,i)=>({id:instrumentId('binance','COIN'+i+'USDT'),exchange:'binance'}));
  const store={watchlist:async()=>rows} as unknown as Store;
  const load=vi.fn(async()=>[]);
  registerWatchlistRoutes(app,store,{binance:adapter,bybit:adapter},new AbortController().signal,load);
  try{
    await app.inject('/api/watchlist?exchange=binance');
    expect(load).not.toHaveBeenCalled();
    await app.inject('/api/watchlist?exchange=binance&priority='+rows[417].id);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(rows[417].id,expect.any(Number),96,'5m',expect.any(AbortSignal),{background:true});
  }finally{await app.close();}
});
it('serves NATR from a covered window and advances the market scan in bounded batches',async()=>{
  const app=Fastify(),adapter={} as Adapter;
  const rows=Array.from({length:510},(_,i)=>({id:instrumentId('binance','COIN'+i+'USDT'),exchange:'binance'}));
  const store={watchlist:async()=>rows} as unknown as Store;
  const load=Object.assign(vi.fn(async()=>[]),{peek:(key:string,before:number)=>
    key!==rows[0].id?[]:Array.from({length:96},(_,i):Bar=>({openAt:before-(96-i)*300_000,
      open:'100',high:'101',low:'99',close:'100',turnover:'1',final:true,quality:'complete',revision:0}))});
  registerWatchlistRoutes(app,store,{binance:adapter,bybit:adapter},new AbortController().signal,load);
  try{
    const url='/api/watchlist?exchange=binance';
    const [cached]=(await app.inject(url+'&priority='+rows[0].id)).json();
    expect(cached.natr5m).toBeCloseTo(2);
    expect(cached.natrAsOf).toBeGreaterThan(0);
    expect(load).not.toHaveBeenCalled();
    await app.inject(url+'&natr=market');
    await app.inject(url+'&natr=market');
    expect(load).toHaveBeenCalledTimes(6);
  }finally{await app.close();}
});
it('keeps scan progress over a 5m boundary, exposes its age and expires old results',async()=>{
  const app=Fastify(),adapter={} as Adapter;
  const id=instrumentId('binance','ETHUSDT');
  const store={watchlist:async()=>[{id,exchange:'binance'}]} as unknown as Store;
  const now=Date.UTC(2026,11,18,12,0,10);
  const clock=vi.spyOn(Date,'now').mockReturnValue(now);
  registerWatchlistRoutes(app,store,{binance:adapter,bybit:adapter},new AbortController().signal,async(_key,before)=>
    Array.from({length:96},(_,i):Bar=>({openAt:before-(96-i)*300_000,open:'100',high:'101',low:'99',close:'100',
      turnover:'1',final:true,quality:'complete',revision:0})));
  const url='/api/watchlist?exchange=binance&natr=market';
  try{
    await app.inject(url);
    clock.mockReturnValue(now+300_000);
    const [row]=(await app.inject(url)).json();
    expect(row.natr5m).toBeCloseTo(2);
    expect(row.natrAsOf).toBe(now-10_000);
    clock.mockReturnValue(now+21*60_000);
    expect((await app.inject(url)).json()[0].natr5m).toBeNull();
  }finally{clock.mockRestore();await app.close();}
});
it('calculates NATR for both exchanges when their watchlists are requested together',async()=>{
  const app=Fastify();
  const stop=new AbortController();
  const adapter={} as Adapter;
  const store={watchlist:async(exchange:Instrument['exchange'])=>Array.from({length:14},(_,index)=>({
    id:instrumentId(exchange,'COIN'+index+'USDT'),exchange,symbol:'COIN'+index+'USDT',
  }))} as unknown as Store;
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  registerWatchlistRoutes(app,store,{binance:adapter,bybit:adapter},stop.signal,async(_id,before)=>{
    await pending;
    return Array.from({length:16},(_,i):Bar=>({openAt:before-(16-i)*300_000,open:'100',high:'101',low:'99',close:'100',
      turnover:'1',final:true,quality:'complete',revision:0}));
  });
  try{
    await app.inject('/api/watchlist?exchange=binance&natr=market');
    await app.inject('/api/watchlist?exchange=bybit&natr=market');
    release();
    const binance=await app.inject('/api/watchlist?exchange=binance');
    const bybit=await app.inject('/api/watchlist?exchange=bybit');
    expect(binance.json()[0].natr5m).toBeCloseTo(2);
    expect(bybit.json()[0].natr5m).toBeCloseTo(2);
  }finally{release();stop.abort();await app.close();}
});

it('reads just one trading instrument and distinguishes inactive from unknown symbols',async()=>{
  const app=Fastify();
  const id=instrumentId('bybit','BTCUSDT');
  const chartInstrument=vi.fn().mockResolvedValueOnce({status:'trading',tickSize:'0.1',turnover24h:'12',priceChange24h:-3})
    .mockResolvedValueOnce({status:'inactive'}).mockResolvedValueOnce(undefined);
  const store={chartInstrument,watchlist:vi.fn()} as unknown as Store;
  const adapter={} as Adapter;
  registerWatchlistRoutes(app,store,{binance:adapter,bybit:adapter},new AbortController().signal);
  try{
    const path='/api/watchlist/instrument?instrumentId=';
    expect((await app.inject(path+'gate:usdt-perp:BTCUSDT')).statusCode).toBe(400);
    expect((await app.inject(path+id)).json()).toEqual({id,status:'trading',turnover24h:'12',priceChange24h:-3});
    expect((await app.inject(path+id)).json()).toEqual({id,status:'inactive'});
    expect((await app.inject(path+id)).json()).toEqual({id,status:'unknown'});
    expect(chartInstrument.mock.calls).toEqual([[id],[id],[id]]);
    expect(store.watchlist).not.toHaveBeenCalled();
  }finally{await app.close();}
});

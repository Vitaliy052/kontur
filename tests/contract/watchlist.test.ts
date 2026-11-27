import Fastify from 'fastify';
import {expect,it,vi} from 'vitest';
import {registerWatchlistRoutes} from '../../apps/server/src/api/watchlist.ts';
import type {Adapter} from '../../apps/server/src/exchanges/adapter.ts';
import type {Store} from '../../apps/server/src/storage/store.ts';
import {binanceCatalog} from '../../apps/server/src/exchanges/binance/normalize.ts';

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

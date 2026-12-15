import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import type {Pool} from 'pg';
import {ListingStore} from '../../apps/server/src/listings/store.ts';
import {readTradingListings,reconcileTradingListings} from '../../apps/server/src/listings/trading.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';
import type {ImportResult} from '../../apps/server/src/listings/normalize.ts';

it('reads all Bybit pages without an eight-instrument cap and separates markets and perpetual types',async()=>{
  const calls:URL[]=[];
  const fetcher:typeof fetch=async input=>{
    const url=new URL(String(input));calls.push(url);
    const spot=url.searchParams.get('category')==='spot';
    const second=url.searchParams.has('cursor');
    return Response.json({retCode:0,result:{category:spot?'spot':'linear',nextPageCursor:spot||second?'':'next%3Dpage',list:
      spot?[{symbol:'ONLYSPOTUSDT',status:'Trading'}]:second?[{symbol:'FEDUSDT',status:'Trading',contractType:'LinearPerpetual',launchTime:'9999999999999'}]:[
        ...Array.from({length:12},(_,i)=>({symbol:'T'+i+'USDT',status:'Trading',contractType:'LinearPerpetual'})),
        {symbol:'FUTUREUSDT',status:'Trading',contractType:'LinearFutures'},
        {symbol:'PREUSDT',status:'Trading',contractType:'LinearPerpetual',isPreListing:true},
        {symbol:'WAITUSDT',status:'PendingOpen',contractType:'LinearPerpetual'},
      ]}});
  };
  const result=await readTradingListings('bybit',['spot','perpetual'],new AbortController().signal,fetcher);
  expect(result.unavailableMarkets).toEqual([]);
  expect(result.trading).toHaveLength(14);
  expect(result.trading).toContainEqual({market:'perpetual',symbol:'FEDUSDT'});
  expect(result.trading).toContainEqual({market:'spot',symbol:'ONLYSPOTUSDT'});
  expect(calls.find(url=>url.searchParams.has('cursor'))?.searchParams.get('cursor')).toBe('next=page');
});

it('keeps successful Binance markets when another market is unavailable and rejects dated futures',async()=>{
  const fetcher:typeof fetch=async input=>{
    if(new URL(String(input)).hostname==='api.binance.com') return new Response(null,{status:429});
    return Response.json({symbols:[{symbol:'LIVEUSDT',status:'TRADING',contractType:'PERPETUAL'},
      {symbol:'DATEDUSDT',status:'TRADING',contractType:'CURRENT_QUARTER'},{symbol:'WAITUSDT',status:'PENDING_TRADING',contractType:'PERPETUAL'}]});
  };
  expect(await readTradingListings('binance',['spot','perpetual'],new AbortController().signal,fetcher)).toEqual({
    unavailableMarkets:['spot'],trading:[{market:'perpetual',symbol:'LIVEUSDT'}],
  });
});

it('accepts the current large Binance spot catalogue while bounding its response',async()=>{
  const fetcher:typeof fetch=async()=>Response.json({symbols:[{symbol:'RWUSDUSDT',status:'TRADING',isSpotTradingAllowed:true}],padding:' '.repeat(9_000_000)});
  expect((await readTradingListings('binance',['spot'],new AbortController().signal,fetcher)).trading).toEqual([{market:'spot',symbol:'RWUSDUSDT'}]);
});

const database=process.env.TEST_DATABASE_URL;
describe.skipIf(!database)('stored trading reconciliation',()=>{
  let pool:Pool;let store:ListingStore;
  const now=Date.UTC(2026,11,6);
  beforeAll(async()=>{({pool}=await testDatabase('listing_trading'));store=new ListingStore(pool);});afterAll(()=>pool?.end());
  it('reconciles all saved undated notices outside feed with history; protects manual and revision states',async()=>{
    const events:{event:ImportResult['events'][number];announcement:ImportResult['announcement']}[]=[];
    for(let i=0;i<13;i++) {
      const id=(7000+i).toString(16).padStart(32,'a');
      const event={market:'perpetual' as const,symbol:'SAVED'+i+'USDT',status:'announced' as const,startsAt:null,depositsAt:null};
      const announcement={id,title:'Old notice',url:'https://www.binance.com/en/support/announcement/detail/'+id,publishTime:now-100*86400000};
      await store.applyOfficial('binance',[{announcement,events:[event],review:null}],now-1000);
      events.push({event,announcement});
    }
    const fetcher:typeof fetch=async()=>Response.json({symbols:events.map(({event})=>({symbol:event.symbol,status:'TRADING',contractType:'PERPETUAL'}))});
    await reconcileTradingListings(store,'binance',new AbortController().signal,fetcher);
    const rows=(await pool.query('SELECT value FROM listing_events')).rows.map(row=>row.value);
    for(const {event,announcement} of events) {
      const row=rows.find(row=>row.symbol===event.symbol);
      expect(row).toMatchObject({status:'launched',startsAt:null,version:2});
      expect((await store.history(row.id))?.previous).toHaveLength(1);
      await store.applyOfficial('binance',[{announcement,events:[event],review:null}],now);
      expect((await store.history(row.id))?.current.status).toBe('launched');
    }
    await reconcileTradingListings(store,'binance',new AbortController().signal,fetcher);
    expect((await store.history(rows.find(row=>row.symbol==='SAVED0USDT').id))?.current.version).toBe(2);
  });
  it('protects manual, cancelled and postponed records and never crosses exchange or market',async()=>{
    const seed=8000;
    for(const [i,status] of (['announced','cancelled','postponed'] as const).entries()) {
      const id=(seed+i).toString(16).padStart(32,'b');
      const article={announcement:{id,title:'Protected',url:'https://www.binance.com/en/support/announcement/detail/'+id,publishTime:now},
        events:[{market:'spot' as const,symbol:'GUARD'+i+'USDT',status:'announced' as const,startsAt:null,depositsAt:null}],review:null};
      await store.applyOfficial('binance',[article],now);
      const saved=(await pool.query('SELECT value FROM listing_events WHERE symbol=$1',[article.events[0].symbol])).rows[0].value;
      // Use the public manual API to protect all three final states, including announced.
      await store.manual({...saved,status},now+1,{id:saved.id,version:saved.version});
    }
    const candidates=[0,1,2].map(i=>({market:'spot' as const,symbol:'GUARD'+i+'USDT'}));
    await store.reconcileTrading('binance',candidates,now+2);
    const protectedRows=(await pool.query("SELECT value FROM listing_events WHERE symbol LIKE 'GUARD%' ORDER BY symbol")).rows.map(row=>row.value);
    expect(protectedRows.map(row=>[row.source,row.status,row.version])).toEqual([
      ['manual','announced',2],['manual','cancelled',2],['manual','postponed',2],
    ]);
    // Same symbols with the wrong market/exchange provide no proof.
    const pending=await store.pendingTrading('binance');
    expect(pending.some(row=>row.symbol.startsWith('GUARD'))).toBe(false);
    await store.reconcileTrading('bybit',candidates,now+3);
    expect((await store.history(protectedRows[0].id))?.current.version).toBe(2);
  });
  it('retains official cancellation/postponement and requires an exact exchange and market match',async()=>{
    for(const [index,status] of (['announced','postponed','cancelled'] as const).entries()) {
      const id=(9000+index).toString(16).padStart(32,'c');
      const event={market:'spot' as const,symbol:'OFFICIAL'+index+'USDT',status:'announced' as const,startsAt:null,depositsAt:null};
      const article={announcement:{id,title:'Official',url:'https://www.binance.com/en/support/announcement/detail/'+id,publishTime:now},events:[event],review:null};
      await store.applyOfficial('binance',[article],now);
      if(status!=='announced') await store.applyOfficial('binance',[{...article,events:[{...event,status}]}],now+1);
    }
    const confirmations=[0,1,2].map(i=>({market:'spot' as const,symbol:'OFFICIAL'+i+'USDT'}));
    await store.reconcileTrading('bybit',confirmations,now+2);
    await store.reconcileTrading('binance',confirmations.map(row=>({...row,market:'perpetual'})),now+2);
    const read=async()=> (await pool.query("SELECT value FROM listing_events WHERE symbol LIKE 'OFFICIAL%' ORDER BY symbol")).rows.map(row=>row.value);
    expect((await read()).map(row=>row.status)).toEqual(['announced','postponed','cancelled']);
    await store.reconcileTrading('binance',confirmations,now+3);
    expect((await read()).map(row=>row.status)).toEqual(['launched','postponed','cancelled']);
  });
});

it('uses configured origins and caches only validated Binance spot data for 15 minutes',async()=>{
  vi.useFakeTimers();
  vi.stubEnv('BINANCE_REST','https://futures.example');
  vi.stubEnv('BINANCE_SPOT_REST','https://spot.example');
  vi.stubEnv('BYBIT_REST','https://bybit.example');
  const signal=new AbortController().signal,calls:URL[]=[];
  const fetcher:typeof fetch=async input=>{
    const url=new URL(String(input));calls.push(url);
    if(url.hostname==='bybit.example')return Response.json({retCode:0,result:{category:'spot',list:[]}});
    if(calls.length===1)return Response.json({});
    return Response.json({symbols:[{symbol:'NEWUSDT',status:'TRADING'}]});
  };
  try {
    const read=()=>readTradingListings('binance',['spot','perpetual'],signal,fetcher);
    expect((await read()).unavailableMarkets).toEqual(['spot']);
    await read();
    vi.advanceTimersByTime(14*60000);
    expect((await read()).trading).toEqual([{market:'spot',symbol:'NEWUSDT'}]);
    expect(calls.filter(url=>url.hostname==='spot.example')).toHaveLength(2);
    vi.advanceTimersByTime(60000);
    await read();
    expect(calls.filter(url=>url.hostname==='spot.example')).toHaveLength(3);
    expect(calls[0].searchParams.get('showPermissionSets')).toBe('false');
    expect(calls.filter(url=>url.href==='https://futures.example/fapi/v1/exchangeInfo')).toHaveLength(4);
    await readTradingListings('bybit',['spot'],signal,fetcher);
    expect(calls.at(-1)?.origin).toBe('https://bybit.example');
  } finally {vi.unstubAllEnvs();vi.useRealTimers();}
});

import {z} from 'zod';
import {listingFetch} from '../exchanges/rest.ts';
import type {ListingExchange,ListingMarket} from './normalize.ts';
import type {ListingStore} from './store.ts';

export type TradingListing={market:ListingMarket;symbol:string};
const instrument=z.object({symbol:z.string().min(2).max(43),status:z.string(),contractType:z.string().optional(),
  isPreListing:z.boolean().optional(),isSpotTradingAllowed:z.boolean().optional()});
const bybitPage=z.object({retCode:z.literal(0),result:z.object({category:z.string(),list:z.array(instrument).max(10_000),nextPageCursor:z.string().optional()})});
const binancePage=z.object({symbols:z.array(instrument).max(20_000)});

// The spot catalogue is large. Cache only validated trading symbols, scoped
// to the actual transport and origin, never an error or the raw response.
const spotCache=new WeakMap<typeof fetch,{url:string;expires:number;symbols:Set<string>}>();
async function request(url:URL,signal:AbortSignal,fetcher:typeof fetch,weight=1) {
  const response=await listingFetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(8_000)]),redirect:'error'},fetcher,weight);
  if(!response.ok||!response.body) {await response.body?.cancel();throw Error('Trading catalogue HTTP '+response.status);}
  const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();if(done) break;
      size+=value.byteLength;
      // Binance spot exchangeInfo currently exceeds 18 MB (permissions/filter data).
      if(size>32_000_000) {await reader.cancel();throw Error('Trading catalogue too large');}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Fetch one catalogue per market, not one request per saved notice. Missing instruments
// are inconclusive: only positive Trading evidence can change a saved listing.
export async function readTradingListings(exchange:ListingExchange,markets:ListingMarket[],signal:AbortSignal,fetcher:typeof fetch=fetch) {
  if(exchange!=='binance'&&exchange!=='bybit')throw Error('Trading confirmation is not supported for this calendar venue');
  const trading:TradingListing[]=[];const unavailableMarkets:ListingMarket[]=[];
  await Promise.all([...new Set(markets)].map(async market=>{
    const marketSignal=AbortSignal.any([signal,AbortSignal.timeout(20_000)]);
    try {
      let live=new Set<string>();
      if(exchange==='bybit') {
        const category=market==='spot'?'spot':'linear';
        const cursors=new Set<string>();let cursor='';
        for(let page=0;;page++) {
          marketSignal.throwIfAborted();
          if(page>=20) throw Error('Bybit catalogue pagination limit');
          const url=new URL('/v5/market/instruments-info',process.env.BYBIT_REST??'https://api.bybit.com');
          url.search=new URLSearchParams({category,...(market==='perpetual'?{limit:'1000'}:{}),...(cursor?{cursor}:{})}).toString();
          const {result}=bybitPage.parse(await request(url,marketSignal,fetcher));
          if(result.category!==category) throw Error('Bybit returned a different market');
          for(const row of result.list) if(row.status==='Trading'&&!row.isPreListing&&
            (market==='spot'||row.contractType==='LinearPerpetual')) live.add(row.symbol);
          if(market==='spot'||!result.nextPageCursor) break;
          cursor=decodeURIComponent(result.nextPageCursor);
          if(cursors.has(cursor)) throw Error('Bybit repeated catalogue cursor');
          cursors.add(cursor);
        }
      } else {
        const spot=market==='spot';
        const url=spot
          ?new URL('/api/v3/exchangeInfo?showPermissionSets=false&symbolStatus=TRADING',process.env.BINANCE_SPOT_REST??'https://api.binance.com')
          :new URL('/fapi/v1/exchangeInfo',process.env.BINANCE_REST??'https://fapi.binance.com');
        const cached=spot?spotCache.get(fetcher):undefined;
        if(cached?.url===url.href&&cached.expires>Date.now()) live=cached.symbols;
        else {
          const result=binancePage.parse(await request(url,marketSignal,fetcher,spot?20:1));
          for(const row of result.symbols) if(row.status==='TRADING'&&(spot?row.isSpotTradingAllowed!==false:row.contractType==='PERPETUAL')) live.add(row.symbol);
          if(spot)spotCache.set(fetcher,{url:url.href,expires:Date.now()+15*60_000,symbols:live});
        }
      }
      for(const symbol of live) trading.push({market,symbol});
    } catch {signal.throwIfAborted();unavailableMarkets.push(market);}
  }));
  return {trading,unavailableMarkets};
}

export async function reconcileTradingListings(store:ListingStore,exchange:ListingExchange,signal:AbortSignal,fetcher:typeof fetch=fetch) {
  if(exchange!=='binance'&&exchange!=='bybit')return {trading:[],unavailableMarkets:[]};
  const pending=await store.pendingTrading(exchange);
  const result=await readTradingListings(exchange,pending.map(row=>row.market),signal,fetcher);
  signal.throwIfAborted();
  await store.reconcileTrading(exchange,result.trading,Date.now());
  return result;
}

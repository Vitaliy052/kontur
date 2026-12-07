import {afterAll,beforeAll,expect,it} from 'vitest';
import type {Pool} from 'pg';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {ListingStore} from '../../apps/server/src/listings/store.ts';
import {officialAnnouncementUrl,type ListingExchange} from '../../apps/server/src/listings/normalize.ts';
let pool:Pool,store:ListingStore;
beforeAll(async()=>{({pool}=await testDatabase('listing_venues'));store=new ListingStore(pool);});
afterAll(async()=>{await pool?.end();});
const cases:[ListingExchange,string,string][]=[
  ['gate','https://www.gate.com/announcements/article/103047','gate:103047'],
  ['bingx','https://bingx.com/en-us/support/articles/123456789','bingx:123456789'],
  ['okx','https://www.okx.com/help/okx-to-list-test-usdt','okx:okx-to-list-test-usdt'],
  ['bitget','https://www.bitget.com/support/articles/123456789','bitget:123456789'],
  ['mexc','https://www.mexc.com/announcements/article/new-listing-123456789','mexc:123456789'],
];
it('validates exact official hosts and gives each venue an independent announcement namespace',()=>{
  for(const [exchange,url,id] of cases){expect(officialAnnouncementUrl(exchange,url)?.id).toBe(id);expect(officialAnnouncementUrl(exchange,url.replace(new URL(url).hostname,'evil.example'))).toBeNull();}
  expect(officialAnnouncementUrl('gate','https://www.okx.com/help/okx-to-list-test-usdt')).toBeNull();
});
it('persists new venues with history and month filtering without changing Binance or Bybit',async()=>{
  for(const [exchange,url,id] of cases){
    const now=Date.parse('2026-12-01T00:00:00Z');
    const event={market:'spot' as const,symbol:'SAMEUSDT',status:'announced' as const,startsAt:Date.parse('2026-12-20T08:00:00Z'),depositsAt:null};
    await store.applyOfficial(exchange,[{announcement:{id,url,title:'New SAME spot listing',publishTime:now},events:[event],review:null}],now);
    await store.applyOfficial(exchange,[{announcement:{id,url,title:'New SAME spot listing',publishTime:now},events:[{...event,startsAt:event.startsAt+3600000}],review:null}],now+1);
    const response=await store.calendar(now,0,{exchange,month:'2026-12'});
    expect(response.upcoming).toHaveLength(1);expect(response.upcoming[0].exchange).toBe(exchange);
    expect((await store.history(response.upcoming[0].id))?.previous).toHaveLength(1);
  }
  expect((await store.calendar(Date.parse('2026-12-01T00:00:00Z'),0,{exchange:'bybit',month:'2026-12'})).upcoming).toHaveLength(0);
});
it('does not present a stale undated official notice as a future listing',async()=>{
  const now=Date.parse('2026-12-01T00:00:00Z');
  await store.applyOfficial('gate',[{announcement:{id:'gate:old',url:'https://www.gate.com/announcements/article/111111',title:'Old spot listing',publishTime:now-31*86400000},
    events:[{market:'spot',symbol:'STALEUSDT',status:'announced',startsAt:null,depositsAt:null}],review:null}],now);
  const result=await store.calendar(now,0,{exchange:'gate',month:'2026-12'});
  expect(result.upcoming.some(item=>item.symbol==='STALEUSDT')).toBe(false);
});

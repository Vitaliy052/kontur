import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import type {Pool} from 'pg';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {ListingStore,type Listing} from '../../apps/server/src/listings/store.ts';
import {registerListings} from '../../apps/server/src/listings/index.ts';

const now=Date.parse('2026-12-15T00:00:00Z');
let pool:Pool,store:ListingStore;
const app=Fastify();
const ids:Record<string,string>={};
async function seed(name:string,startsAt:number|null,status:Listing['status']='announced',extra:Partial<Listing>={}) {
  const value:Listing={id:randomUUID(),exchange:'bybit',market:'spot',symbol:name+'USDT',title:name,
    url:'https://announcements.bybit.com/en/article/test--art123456abcd/',announcementId:'art123456abcd',
    publishTime:now,updatedAt:now,version:1,source:'official',startsAt,depositsAt:null,status,...extra};
  await pool.query('INSERT INTO listing_events(id,exchange,market,symbol,value) VALUES($1,$2,$3,$4,$5)',
    [value.id,value.exchange,value.market,value.symbol,value]);
  ids[name]=value.id;return value;
}
beforeAll(async()=>{
  ({pool}=await testDatabase('listing_month'));store=new ListingStore(pool);registerListings(app,pool);
  for(let n=0;n<40;n++) await seed('PAST'+n,Date.parse('2026-12-05T00:00:00Z')+n,'launched');
  for(let n=0;n<110;n++) await seed('NEXT'+n,Date.parse('2026-12-20T00:00:00Z')+n);
  await seed('BEFORE',Date.parse('2026-11-30T20:59:59.999Z'));
  await seed('FIRST',Date.parse('2026-11-30T21:00:00Z'));
  await seed('LAST',Date.parse('2026-12-31T20:59:59.999Z'));
  await seed('AFTER',Date.parse('2026-12-31T21:00:00Z'));
  await seed('CANCELLED',Date.parse('2026-12-25T00:00:00Z'),'cancelled');
  await seed('POSTPONED',Date.parse('2026-12-25T00:00:00Z'),'postponed');
  await seed('UNDATED',null);
  await seed('CANCELLEDUNDATED',null,'cancelled');
  await seed('AGEDUNDATED',null,'announced',{exchange:'binance',publishTime:now-31*86400000});
  await seed('OTHER',Date.parse('2026-12-20T00:00:00Z'),'announced',{exchange:'binance',market:'perpetual'});
  const current=await seed('HISTORY',Date.parse('2027-01-05T00:00:00Z'),'postponed',{version:2});
  await pool.query('INSERT INTO listing_history(event_id,version,value) VALUES($1,1,$2)',
    [current.id,{...current,version:1,startsAt:Date.parse('2026-12-10T00:00:00Z'),status:'announced'}]);
},30000);
afterAll(async()=>{await app.close();await pool?.end();});

it('returns every dated event of the month without either legacy limit or archive offset',async()=>{
  const result=await store.calendar(now,999,{month:'2026-12'});
  expect(result.upcoming).toHaveLength(114); // 110 + LAST + POSTPONED + OTHER + UNDATED
  expect(result.archive).toHaveLength(42); // 40 + FIRST + CANCELLED
  expect(result.hasMoreArchive).toBe(false);
  expect(result.archive.map(x=>x.id)).toContain(ids.PAST0);
  expect(result.upcoming.map(x=>x.id)).toContain(ids.NEXT109);
});
it('uses Moscow midnight bounds and current status/time rather than historical versions',async()=>{
  const result=await store.calendar(now,0,{month:'2026-12'});
  const all=[...result.upcoming,...result.archive].map(x=>x.id);
  expect(all).toContain(ids.FIRST);expect(all).toContain(ids.LAST);
  for(const name of ['BEFORE','AFTER','HISTORY','CANCELLEDUNDATED','AGEDUNDATED']) expect(all).not.toContain(ids[name]);
  expect(result.archive.map(x=>x.id)).toContain(ids.CANCELLED);
  expect(result.upcoming.map(x=>x.id)).toEqual(expect.arrayContaining([ids.POSTPONED,ids.UNDATED]));
  const january=await store.calendar(now,0,{month:'2027-01'});
  expect(january.upcoming.map(x=>x.id)).toEqual(expect.arrayContaining([ids.HISTORY,ids.AFTER,ids.UNDATED]));
  expect((await store.history(ids.HISTORY))?.previous).toHaveLength(1);
});
it('keeps exchange and market filters in monthly reads',async()=>{
  const result=await store.calendar(now,0,{month:'2026-12',exchange:'binance',market:'perpetual'});
  expect(result.upcoming.map(x=>x.id)).toEqual([ids.OTHER]);expect(result.archive).toEqual([]);
});
it('keeps legacy limits and archive pagination when month is absent',async()=>{
  const first=await store.calendar(now,0),second=await store.calendar(now,30);
  expect(first.upcoming).toHaveLength(100);expect(first.archive).toHaveLength(30);
  expect(first.hasMoreArchive).toBe(true);expect(second.hasMoreArchive).toBe(false);
  expect(second.archive.length).toBeGreaterThan(0);
  expect(second.archive.map(x=>x.id).some(id=>first.archive.some(x=>x.id===id))).toBe(false);
});
it('accepts a calendar month over HTTP and rejects malformed or nonexistent months',async()=>{
  const clock=vi.spyOn(Date,'now').mockReturnValue(now);
  try {
    const result=await app.inject('/api/listings?month=2026-12&exchange=bybit&market=spot');
    expect(result.statusCode).toBe(200);
    expect(result.json().archive).toHaveLength(42);
    for(const month of ['2026-00','2026-13','2026-1','2026-12-01','0000-01']) {
      expect((await app.inject('/api/listings?month='+month)).statusCode).toBe(400);
    }
  } finally {clock.mockRestore();}
});

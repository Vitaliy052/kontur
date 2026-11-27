import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import Fastify from 'fastify';
import {Pool} from 'pg';
import {normalizeBybit,normalizeBybitIndex,officialAnnouncementUrl} from '../../apps/server/src/listings/normalize.ts';
import {readBybitListings} from '../../apps/server/src/listings/bybit.ts';
import {registerListings} from '../../apps/server/src/listings/index.ts';
import {ListingStore} from '../../apps/server/src/listings/store.ts';
import {migrate} from '../../apps/server/src/storage/migrate.ts';
import {createApp} from '../../apps/server/src/api/app.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import {Store} from '../../apps/server/src/storage/store.ts';

const meta={url:'https://announcements.bybit.com/en/article/test--art123456abcd/',title:'Bybit Will List ABC on Spot',publishTime:Date.UTC(2026,10,23)};
const startsAt=Date.UTC(2026,10,27,14);
const depositsAt=Date.UTC(2026,10,26,10);
const spot='<h3>Listing Timeline</h3><p>New Spot Trading Pairs: <strong>ABC/USDT</strong> and <strong>DEF/USDT</strong></p>'+
  '<p>ABC Deposits: Opens on Nov 26, 2026, 10:00AM UTC</p><p>ABC Listing: Nov 27, 2026, 2:00PM UTC</p>'+
  '<p>DEF Listing: Nov 27, 2026, 2:00PM UTC</p>';

describe('Bybit listing announcements',()=>{
  it('extracts two distinct spot instruments and keeps deposits separate',()=>{
    const result=normalizeBybit(meta,spot);
    expect(result.events).toEqual([
      {market:'spot',symbol:'ABCUSDT',startsAt,depositsAt,status:'announced'},
      {market:'spot',symbol:'DEFUSDT',startsAt,depositsAt:null,status:'announced'},
    ]);
    expect(result.review).toBeNull();
  });
  it('keeps spot and perpetual announcements for the same symbol distinct',()=>{
    const html=spot+'<p>Bybit will list the ABCUSDT Perpetual Contract on Nov 28, 2026, 8:00AM UTC.</p>';
    expect(normalizeBybit(meta,html).events.filter(x=>x.symbol==='ABCUSDT').map(x=>[x.market,x.startsAt])).toEqual([
      ['spot',startsAt],['perpetual',Date.UTC(2026,10,28,8)],
    ]);
  });
  it('does not turn publication, deposits or campaigns into a launch time',()=>{
    const result=normalizeBybit(meta,'<p>New Spot Trading Pairs: ABC/USDT</p><p>ABC Deposits: Opens on Nov 26, 2026, 10:00AM UTC</p><p>Campaign starts: Nov 27, 2026, 2:00PM UTC</p>');
    expect(result.events).toEqual([{market:'spot',symbol:'ABCUSDT',startsAt:null,depositsAt,status:'announced'}]);
  });
  it('does not interpret a UTC offset as a UTC timestamp',()=>{
    const result=normalizeBybit(meta,'<p>New Spot Trading Pairs: ABC/USDT</p><p>ABC Listing: Nov 27, 2026, 2:00PM UTC+8</p>');
    expect(result.events[0]).toMatchObject({startsAt:null});
  });
  it('assigns a shared launch time only to the explicitly named contracts',()=>{
    const result=normalizeBybit(meta,'<p>Bybit will list the ABCUSDT and DEFUSDT Perpetual Contracts on Nov 27, 2026, 2:00PM UTC.</p>'+
      '<p>Other contracts, including GHIUSDT, are available.</p>');
    expect(result.events.map(item=>[item.symbol,item.startsAt])).toEqual([['ABCUSDT',startsAt],['DEFUSDT',startsAt]]);
  });
  it('queues conflicting launch times and applies no guessed timestamp',()=>{
    const result=normalizeBybit(meta,spot+'<p>ABC Listing: Nov 28, 2026, 2:00PM UTC</p>');
    expect(result.review).toBeTruthy();
    expect(result.events.find(x=>x.symbol==='ABCUSDT')?.startsAt).toBeNull();
  });
  it('sends two different times on one launch line for manual review',()=>{
    const result=normalizeBybit(meta,'<p>New Spot Trading Pairs: ABC/USDT and DEF/USDT</p>'+
      '<p>On Spot, ABC/USDT will be listed Nov 27, 2026, 2:00PM UTC and DEF/USDT will be listed Nov 28, 2026, 2:00PM UTC.</p>');
    expect(result.events.map(item=>item.startsAt)).toEqual([null,null]);
    expect(result.review).toBeTruthy();
  });
  it('recognizes explicit postponement and cancellation without mistaking discretion for cancellation',()=>{
    const postponed=normalizeBybit(meta,spot+'<p>The listing of ABC/USDT on Spot has been postponed to Nov 28, 2026, 2:00PM UTC.</p>');
    expect(postponed.events.find(x=>x.symbol==='ABCUSDT')).toMatchObject({status:'postponed',startsAt:Date.UTC(2026,10,28,14)});
    const cancelled=normalizeBybit(meta,'<p>The listing of ABC/USDT on Spot has been cancelled.</p>');
    expect(cancelled.events).toEqual([{market:'spot',symbol:'ABCUSDT',status:'cancelled',startsAt:null,depositsAt:null}]);
    expect(normalizeBybit(meta,spot+'<p>Bybit reserves the right to cancel listings.</p>').events[0].status).toBe('announced');
  });
  it('takes the new time from the rescheduling clause when the old time also appears',()=>{
    const result=normalizeBybit(meta,'<p>The listing of ABC/USDT on Spot, originally set for Nov 27, 2026, 2:00PM UTC, '+
      'has been rescheduled to Nov 28, 2026, 2:00PM UTC.</p>');
    expect(result.events[0]).toMatchObject({status:'postponed',startsAt:Date.UTC(2026,10,28,14)});
  });
  it('recognizes a separate new listing date when the exact spot pair is named',()=>{
    const result=normalizeBybit(meta,'<p>Bybit will postpone the listing of ABC/USDT on Spot.</p>'+
      '<p>New Listing Date: Nov 28, 2026, 10AM UTC</p>');
    expect(result.events[0]).toMatchObject({status:'postponed',startsAt:Date.UTC(2026,10,28,10)});
  });
  it('flags an asset-only announcement without inventing a USDT trading pair',()=>{
    expect(normalizeBybit(meta,'<p>ABC Listing: Nov 27, 2026, 2:00PM UTC</p>')).toMatchObject({events:[],review:expect.any(String)});
  });
  it('recognizes an officially reported open market while leaving its exact launch time unknown',()=>{
    const title='New listing: ABCUSDT Perpetual Contract in Innovation Zone';
    const html='<p>Bybit has listed the ABCUSDT Perpetual Contract in the Innovation Zone. Trading is now open.</p>'+
      '<table><tr><td>USDT Perpetual Contract</td><td><a href="https://www.bybit.com/trade/usdt/ABCUSDT">ABCUSDT</a></td></tr></table>';
    expect(normalizeBybit({...meta,title},html).events).toEqual([{market:'perpetual',symbol:'ABCUSDT',status:'launched',startsAt:null,depositsAt:null}]);
  });
});

it('accepts only HTTPS article links on their exchange hosts and strips tracking',()=>{
  const binance='https://www.binance.com/en/support/announcement/detail/8bd2b3a7684749bba472e71fc3ad8043';
  expect(officialAnnouncementUrl('binance',binance+'?from=calendar#info')?.url).toBe(binance);
  expect(officialAnnouncementUrl('bybit',meta.url)?.id).toBe('art123456abcd');
  for(const url of ['http://www.binance.com/en/support/announcement/detail/8bd2b3a7684749bba472e71fc3ad8043',
    binance.replace('www.binance.com','www.binance.com.evil.test'),binance.replace('www.binance.com','www.binance.com@localhost'),
    binance.replace('www.binance.com','www.binance.com:8443')]) expect(officialAnnouncementUrl('binance',url)).toBeNull();
});

it('reads separate Bybit pages and fetches each trusted article only once per poll',async()=>{
  const second={...meta,url:meta.url.replace('123456abcd','123456abce')};
  const requests:URL[]=[];
  const fetcher:typeof fetch=async (input,options)=>{
    const url=new URL(String(input));
    requests.push(url);
    expect(options?.redirect).toBe('error');
    if(url.hostname==='announcements.bybit.com') return new Response(spot);
    const page=Number(url.searchParams.get('page'));
    expect(url.pathname).toBe('/v5/announcements/index');
    expect(url.searchParams.get('locale')).toBe('en-US');
    expect(url.searchParams.get('type')).toBe('new_crypto');
    return Response.json({retCode:0,result:{total:21,list:page===1?Array(20).fill(meta):[second]}});
  };
  const result=await readBybitListings(new AbortController().signal,fetcher);
  expect(result.map(x=>x.announcement.id)).toEqual(['art123456abcd','art123456abce']);
  expect(requests.filter(x=>x.hostname==='announcements.bybit.com')).toHaveLength(2);
  expect(requests.filter(x=>x.hostname==='api.bybit.com')).toHaveLength(2);
});

it('uses explicit Bybit index terms when article pages are unavailable',async()=>{
  const rows=[
    {title:'New listing: Listing of ABCUSDT on Bybit TradFi Perpetual on Nov 27, 2026, 2:00PM UTC'},
    {title:'New listing: DEFUSDT Perpetual Contract',description:'Bybit has listed the DEFUSDT Perpetual Contract.'},
    {title:'Bybit to List GHI on Spot',description:'New Spot Trading Pairs: GHI/USDT. GHI Listing: Nov 27, 2026, 2:00PM UTC.'},
    {title:'Bybit to List JKL/USDT on Spot',description:'The prize campaign starts on Nov 27, 2026, 2:00PM UTC.'},
    {title:'Bybit to List MNO on Spot',description:'Deposit MNO to share a 250,000 USDT prize pool.'},
    {title:'The Spot listing of PQR/USDT has been cancelled'},
    {title:'The Spot listing of STU/USDT has been postponed',description:'New Listing Date: Nov 27, 2026, 2:00PM UTC.'},
    {title:'Bybit to List VWX/USDT on Spot',description:'The listing has been postponed.'},
    {title:'Bybit to List YZA/USDT on Spot on Nov 27, 2026, 2:00PM UTC'},
  ].map((row,index)=>({...meta,...row,url:meta.url.replace('--art123456abcd','-blt'+(100+index)),
    dateTimestamp:startsAt,startDateTimestamp:startsAt}));
  const fetcher:typeof fetch=async input=>new URL(String(input)).hostname==='api.bybit.com'
    ? Response.json({retCode:0,result:{total:rows.length,list:rows}})
    : new Response(null,{status:503});
  const output=await readBybitListings(new AbortController().signal,fetcher);
  expect(output.map(row=>row.events.map(event=>[event.market,event.symbol,event.status,event.startsAt]))).toEqual([
    [['perpetual','ABCUSDT','announced',startsAt]],
    [['perpetual','DEFUSDT','launched',null]],
    [['spot','GHIUSDT','announced',startsAt]],
    [['spot','JKLUSDT','announced',null]],
    [],
    [['spot','PQRUSDT','cancelled',null]],
    [['spot','STUUSDT','postponed',startsAt]],
    [],
    [['spot','YZAUSDT','announced',startsAt]],
  ]);
  expect(output.every(row=>row.articleUnavailable)).toBe(true);
  expect(output[4].review).toBeTruthy();
  expect(output[7].review).toBeTruthy();
});

it('uses the index for the rest of a poll when an article batch is unavailable',async()=>{
  const list=Array.from({length:5},(_,index)=>({...meta,title:'New listing: ABCUSDT Perpetual Contract',
    url:meta.url.replace('123456abcd',String(index+1))}));
  let attempts=0;
  const fetcher:typeof fetch=async input=>{
    if(new URL(String(input)).hostname==='api.bybit.com') return Response.json({retCode:0,result:{total:list.length,list}});
    attempts++;
    if(attempts%2===0) return new Response(null,{status:503});
    throw new DOMException('Request timed out','TimeoutError');
  };
  const output=await readBybitListings(new AbortController().signal,fetcher);
  expect(attempts).toBe(4);
  expect(output.map(item=>item.announcement.id)).toEqual(['art1','art2','art3','art4','art5']);
  expect(output.every(item=>item.articleUnavailable&&item.events[0]?.symbol==='ABCUSDT')).toBe(true);
});

it('checks untimed announcements against the live Bybit catalogue before showing them as upcoming',async()=>{
  const list=[{...meta,title:'New listing: ABCUSDT Perpetual Contract'},
    {...meta,title:'New listing: DEFUSDT Perpetual Contract',url:meta.url.replace('123456abcd','123456abce')}];
  const launchTime=Date.UTC(2026,0,1);
  const fetcher:typeof fetch=async input=>{
    const url=new URL(String(input));
    if(url.pathname==='/v5/announcements/index') return Response.json({retCode:0,result:{total:list.length,list}});
    if(url.pathname==='/v5/market/instruments-info') {
      const symbol=url.searchParams.get('symbol');
      return Response.json({retCode:0,result:{list:[{symbol,status:symbol==='ABCUSDT'?'Trading':'PendingOpen',launchTime:String(launchTime)}]}});
    }
    return new Response(null,{status:503});
  };
  const rows=await readBybitListings(new AbortController().signal,fetcher);
  expect(rows.flatMap(row=>row.events).map(({symbol,status,startsAt})=>({symbol,status,startsAt}))).toEqual([
    {symbol:'ABCUSDT',status:'launched',startsAt:launchTime},
    {symbol:'DEFUSDT',status:'announced',startsAt:null},
  ]);
});

const database=process.env.TEST_LISTINGS_DATABASE_URL??process.env.TEST_DATABASE_URL;
describe.skipIf(!database)('persistent calendar',()=>{
  const pool=new Pool({connectionString:database});
  const app=Fastify();
  const store=new ListingStore(pool);
  const now=Date.UTC(2026,10,25);
  beforeAll(async()=>{
    await migrate(pool);
    registerListings(app,pool);
  });
  afterAll(async()=>{
    await app.close();
    await pool.end();
  });
  it('imports official Binance events without duplicates and keeps their source status independent of Bybit',async()=>{
    const seed=Date.now().toString(16);
    const id=seed.padStart(32,'7');
    const symbol='B'+seed.toUpperCase()+'USDT';
    const announcement={id,url:'https://www.binance.com/en/support/announcement/detail/'+id,
      title:'Binance launches a perpetual contract',publishTime:now};
    const event={symbol,market:'perpetual' as const,status:'announced' as const,startsAt, depositsAt:null};
    const article={announcement,events:[event],review:'Проверь анонс'};
    await store.applyOfficial('binance',[article],now);
    await store.applyOfficial('binance',[article],now+1);
    await store.sourceFailure('binance',now+2);
    const calendar=await store.calendar(now+2,0,{exchange:'binance'});
    expect(calendar.binance).toEqual({state:'unavailable',lastAttemptAt:now+2,lastSuccessAt:now+1});
    expect(calendar.bybit.state).toBe('waiting');
    expect(calendar.upcoming.filter(item=>item.symbol===symbol)).toEqual([
      expect.objectContaining({exchange:'binance',source:'official',startsAt,version:1}),
    ]);
    expect(calendar.reviews).toContainEqual(expect.objectContaining({id,exchange:'binance',events:[expect.objectContaining({symbol})]}));
    expect((await app.inject({method:'POST',url:'/api/listings/reviews/'+id+'/dismiss'})).statusCode).toBe(200);
    expect((await store.calendar(now+2,0)).reviews.some(item=>item.id===id)).toBe(false);
  });
  it('archives old Binance notices without a confirmed time while retaining fresh and dated listings',async()=>{
    const id='8'.repeat(32);
    const launch=now+86_400_000;
    const announcement={id,url:'https://www.binance.com/en/support/announcement/detail/'+id,
      title:'Binance spot trading pairs',publishTime:now-31*86_400_000};
    const event={symbol:'AGEDUSDT',market:'spot' as const,status:'announced' as const,startsAt:null,depositsAt:null};
    await store.applyOfficial('binance',[{announcement,events:[event,{...event,symbol:'DATEDUSDT',startsAt:launch}],review:null}],now);
    const newer={...announcement,id:'9'.repeat(32),publishTime:now};
    await store.applyOfficial('binance',[{announcement:newer,events:[{...event,symbol:'FRESHUSDT'}],review:null}],now);
    const calendar=await store.calendar(now,0,{exchange:'binance'});
    expect(calendar.archive.some(row=>row.symbol==='AGEDUSDT')).toBe(true);
    expect(calendar.upcoming.map(row=>row.symbol)).toEqual(expect.arrayContaining(['FRESHUSDT','DATEDUSDT']));
    expect(calendar.upcoming.some(row=>row.symbol==='AGEDUSDT')).toBe(false);
  });
  it('keeps one event per launch across repeated delivery, revision and cancellation',async()=>{
    const seed=Date.now().toString(16);
    const ticker='Z'+seed.toUpperCase();
    const first={...meta,url:meta.url.replace('123456abcd',seed+'a')};
    const second={...meta,url:meta.url.replace('123456abcd',seed+'b'),publishTime:meta.publishTime+100};
    const third={...meta,url:meta.url.replace('123456abcd',seed+'c'),publishTime:meta.publishTime+200};
    const importArticle=(details:typeof meta,html:string)=>normalizeBybit(details,html.replaceAll('ABC',ticker));
    const initial=importArticle(first,'<p>New Spot Trading Pairs: ABC/USDT</p><p>ABC Listing: Nov 27, 2026, 2:00PM UTC</p>');
    await Promise.all([store.applyOfficial('bybit',[initial],now),store.applyOfficial('bybit',[initial],now)]);
    const duplicate=importArticle(second,'<p>New Spot Trading Pairs: ABC/USDT</p><p>ABC Listing: Nov 27, 2026, 2:00PM UTC</p>');
    await store.applyOfficial('bybit',[duplicate],now);
    const before=(await store.calendar(now,0)).upcoming.filter(row=>row.symbol===ticker+'USDT');
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({startsAt,version:1});
    const moved=importArticle(second,'<p>The listing of ABC/USDT on Spot has been postponed to Nov 28, 2026, 2:00PM UTC.</p>');
    const cancelled=importArticle(third,'<p>The listing of ABC/USDT on Spot has been cancelled.</p>');
    await store.applyOfficial('bybit',[moved],now);
    await store.applyOfficial('bybit',[cancelled,moved,initial],now);
    const history=await store.history(before[0].id);
    expect(history?.current).toMatchObject({status:'cancelled',startsAt:null,version:3});
    expect(history?.previous.map(row=>[row.status,row.startsAt])).toEqual([
      ['postponed',Date.UTC(2026,10,28,14)],['announced',startsAt],
    ]);
  });
  it('preserves an owner revision, rejects stale writes and persists source failure separately',async()=>{
    const seed=Date.now().toString(16);
    const ticker='Y'+seed.toUpperCase();
    const details={...meta,url:meta.url.replace('123456abcd',seed+'d')};
    const initial=normalizeBybit(details,'<p>New Spot Trading Pairs: '+ticker+'/USDT</p>');
    await store.applyOfficial('bybit',[initial],now);
    const row=(await store.calendar(now,0)).upcoming.find(item=>item.symbol===ticker+'USDT')!;
    const payload={version:row.version,exchange:'bybit',market:'spot',symbol:row.symbol,
      title:row.title,url:row.url,publishTime:row.publishTime,startsAt,depositsAt:null,status:'announced'};
    const path='/api/listings/'+row.id;
    expect((await app.inject({method:'PATCH',url:path,payload})).statusCode).toBe(200);
    expect((await app.inject({method:'PATCH',url:path,payload})).statusCode).toBe(409);
    await store.applyOfficial('bybit',[initial],now+100);
    await store.sourceFailure('bybit',now+200);
    expect((await store.history(row.id))?.current).toMatchObject({source:'manual',startsAt,version:2});
    expect((await store.calendar(now+200,0)).bybit).toMatchObject({state:'unavailable',lastSuccessAt:now+100});
  });
  it('publishes Bybit index rows and keeps more complete article terms on later outages',async()=>{
    const seed=Date.now().toString(16);
    const base='F'+seed.toUpperCase();
    const pollTime=now+1000;
    const details={...meta,url:meta.url.replace('123456abcd',seed+'f'),title:`Bybit to List ${base}/USDT on Spot`};
    const fromIndex={...normalizeBybitIndex(details),articleUnavailable:true};
    await store.applyOfficial('bybit',[fromIndex],pollTime);
    const calendar=await store.calendar(pollTime,0);
    expect(calendar.bybit).toMatchObject({state:'partial',lastSuccessAt:pollTime,lastAttemptAt:pollTime});
    const row=calendar.upcoming.find(item=>item.symbol===base+'USDT')!;
    expect(row).toMatchObject({startsAt:null,status:'announced',version:1});
    await store.applyOfficial('bybit',[normalizeBybit(details,`<p>${base} Listing: Nov 27, 2026, 2:00PM UTC</p>`)],pollTime+1);
    const otherTime={...normalizeBybitIndex({...details,description:`${base} Listing: Nov 28, 2026, 2:00PM UTC`}),articleUnavailable:true};
    await store.applyOfficial('bybit',[otherTime],pollTime+2);
    expect((await store.history(row.id))?.current).toMatchObject({startsAt,status:'announced',version:2});
    await store.applyOfficial('bybit',[normalizeBybit(details,`<p>The listing of ${base}/USDT on Spot has been cancelled.</p>`)],pollTime+3);
    await store.applyOfficial('bybit',[fromIndex],pollTime+4);
    expect((await store.history(row.id))?.current).toMatchObject({startsAt:null,status:'cancelled',version:3});
    await store.sourceFailure('bybit',pollTime+5);
    expect((await store.calendar(pollTime+5,0)).bybit).toMatchObject({state:'unavailable',lastSuccessAt:pollTime+4});
  });
  it('keeps the full article cancellation over an older Bybit index description',async()=>{
    const seed=Date.now().toString(16);
    const symbol='P'+seed.toUpperCase()+'USDT';
    const pollTime=now+2000;
    const details={...meta,url:meta.url.replace('123456abcd',seed+'a'),title:`New listing: ${symbol} Perpetual Contract`};
    const fromIndex={...normalizeBybitIndex({...details,description:`Bybit has listed the ${symbol} Perpetual Contract.`}),articleUnavailable:true};
    await store.applyOfficial('bybit',[fromIndex],pollTime);
    const row=(await store.calendar(pollTime,0)).archive.find(item=>item.symbol===symbol)!;
    expect(row).toMatchObject({status:'launched',version:1});
    const cancellation=normalizeBybit(details,`<p>Listing of the ${symbol} Perpetual Contract has been cancelled.</p>`);
    await store.applyOfficial('bybit',[cancellation],pollTime+1);
    await store.applyOfficial('bybit',[fromIndex],pollTime+2);
    expect((await store.history(row.id))?.current).toMatchObject({status:'cancelled',version:2});
  });
  it('keeps a symbol correction when the upstream article is imported again',async()=>{
    const seed=Date.now().toString(16);
    const oldSymbol='W'+seed.toUpperCase()+'USDT';
    const newSymbol='X'+seed.toUpperCase()+'USDT';
    const details={...meta,url:meta.url.replace('123456abcd',seed+'d')};
    const original=normalizeBybit(details,'<p>New Spot Trading Pairs: '+oldSymbol.replace('USDT','/USDT')+'</p>');
    await store.applyOfficial('bybit',[original],now);
    const before=(await store.calendar(now,0)).upcoming.find(item=>item.symbol===oldSymbol)!;
    const {market,status,title,url,publishTime,startsAt,depositsAt,exchange,version,id}=before;
    expect((await app.inject({method:'PATCH',url:'/api/listings/'+id,
      payload:{market,status,title,url,publishTime,startsAt,depositsAt,exchange,version,symbol:newSymbol}})).statusCode).toBe(200);
    await store.applyOfficial('bybit',[original],now);
    expect((await store.calendar(now,0)).upcoming.filter(item=>[oldSymbol,newSymbol].includes(item.symbol)).map(item=>item.symbol))
      .toEqual([newSymbol]);
  });
  it('filters archived listings on the server before paging the result',async()=>{
    const seed=Date.now().toString(16);
    const payload={exchange:'binance',market:'perpetual',symbol:'A'+seed.toUpperCase()+'USDT',status:'cancelled',
      startsAt:null,depositsAt:null,publishTime:null,title:'Binance Futures launch test',
      url:'https://www.binance.com/en/support/announcement/detail/'+seed.padStart(32,'1')};
    expect((await app.inject({method:'POST',url:'/api/listings',payload})).statusCode).toBe(201);
    const response=await app.inject('/api/listings?exchange=binance&market=perpetual');
    expect(response.statusCode).toBe(200);
    expect(response.json().archive).toEqual(expect.arrayContaining([expect.objectContaining({symbol:payload.symbol})]));
    expect(response.json().archive.every((item:{exchange:string;market:string})=>item.exchange==='binance'&&item.market==='perpetual')).toBe(true);
  });
  it('returns the matched events for an article review even under another exchange filter',async()=>{
    const seed=Date.now().toString(16);
    const symbol='R'+seed.toUpperCase();
    const details={...meta,url:meta.url.replace('123456abcd',seed+'e')};
    const result=normalizeBybit(details,'<p>New Spot Trading Pairs: '+symbol+'/USDT</p>'+
      '<p>'+symbol+' Listing: Nov 28, 2026, 10:00AM UTC</p><p>'+symbol+' Listing: Nov 28, 2026, 11:00AM UTC</p>');
    await store.applyOfficial('bybit',[result],now);
    const response=await app.inject('/api/listings?exchange=binance');
    const review=response.json().reviews.find((item:{id:string})=>item.id===result.announcement.id);
    expect(review?.events).toEqual([expect.objectContaining({exchange:'bybit',symbol:symbol+'USDT'})]);
  });
  it('requires an owner session for API reads and a valid CSRF token for writes',async()=>{
    const origin='http://127.0.0.1';
    const password='calendar-only-test-password';
    const secured=createApp({origin,ownerHash:await hashPassword(password),secureCookie:false,sessions:new Store(pool)});
    try {
      registerListings(secured,pool);
      expect((await secured.inject('/api/listings')).statusCode).toBe(401);
      const login=await secured.inject({method:'POST',url:'/api/login',headers:{origin},payload:{password}});
      expect(login.statusCode).toBe(200);
      const cookie=login.cookies[0];
      const headers={origin,cookie:cookie.name+'='+cookie.value};
      expect((await secured.inject({url:'/api/listings',headers})).statusCode).toBe(200);
      expect((await secured.inject({method:'POST',url:'/api/listings',headers,payload:{}})).statusCode).toBe(403);
      const seed=Date.now().toString(16);
      const payload={exchange:'binance',market:'spot',symbol:'E'+seed.toUpperCase()+'USDT',status:'announced',
        startsAt:null,depositsAt:null,publishTime:null,title:'Authenticated listing',
        url:'https://www.binance.com/en/support/announcement/detail/'+seed.padStart(32,'2')};
      const saved=await secured.inject({method:'POST',url:'/api/listings',
        headers:{...headers,'x-csrf-token':login.json().csrf},payload});
      expect(saved.statusCode).toBe(201);
      expect(saved.json()).toMatchObject({source:'manual',startsAt:null});
    } finally {await secured.close();}
  });
});

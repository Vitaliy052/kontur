import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {readBingxListings} from '../../apps/server/src/listings/bingx.ts';

const fixtures=JSON.parse(readFileSync(new URL('../fixtures/bingx-public-announcements.json',import.meta.url),'utf8'));
const signal=()=>new AbortController().signal;
function feed(spot:unknown[]=fixtures.spot,futures:unknown[]=fixtures.futures):typeof fetch {
  return (async (input:URL|string|Request)=>{
    const url=new URL(String(input));
    const data=url.searchParams.get('page')==='1'?(url.searchParams.get('contentType')==='SpotListing'?spot:futures):[];
    return Response.json({code:0,data});
  }) as typeof fetch;
}
describe('BingX public article importer',()=>{
  it('imports live official spot body dates without treating publication as launch',async()=>{
    const result=await readBingxListings(signal(),feed());
    const self=result.find(x=>x.announcement.id==='bingx:18534916248975')!;
    expect(self.announcement.url).toBe('https://bingx.com/en-us/support/articles/18534916248975');
    expect(self.announcement.publishTime).toBe(Date.parse('2026-11-26T06:48:00Z'));
    expect(self.events).toEqual([{market:'spot',symbol:'SELFUSDT',status:'announced',startsAt:Date.parse('2026-12-01T07:00:00Z'),depositsAt:Date.parse('2026-11-30T07:00:00Z')}]);
    expect(self.review).toBeNull();
  });
  it('reads explicit perpetual pairs, multi-pair schedules and body table symbols',async()=>{
    const result=await readBingxListings(signal(),feed());
    for(const [id,pairs,date] of [
      ['18598974299535',['ICEUSDT'],'2026-12-01T08:00:00Z'],
      ['18552171425295',['MONTRAUSDT'],'2026-11-27T12:30:00Z'],
      ['18503989990287',['JACKETUSDT','FIONAUSDT'],'2026-11-24T04:30:00Z'],
    ] as const) {
      expect(result.find(x=>x.announcement.id==='bingx:'+id)?.events).toEqual(pairs.map(symbol=>({market:'perpetual',symbol,status:'announced',startsAt:Date.parse(date),depositsAt:null})));
    }
    expect(result.find(x=>x.announcement.id==='bingx:18644683819023')).toMatchObject({events:[],review:expect.any(String)});
  });
  it('binds a shared schedule to both explicit spot pairs',async()=>{
    const result=await readBingxListings(signal(),feed());
    expect(result.find(x=>x.announcement.id==='bingx:18455221717519')?.events).toEqual(['ANTBUSDT','ANTXUSDT'].map(symbol=>({market:'spot',symbol,status:'announced',startsAt:Date.parse('2026-11-20T02:30:00Z'),depositsAt:Date.parse('2026-11-20T02:00:00Z')})));
  });
  it('does not infer market, symbol or time from title and marks missing article content',async()=>{
    const [result]=await readBingxListings(signal(),feed([{...fixtures.spot[0],content:'',title:'SELF/USDT Spot Listing 2026-12-01 07:00 UTC'}],[]));
    expect(result).toMatchObject({events:[],articleUnavailable:true,review:expect.any(String)});
  });
  it('rejects API failures and malformed feeds',async()=>{
    await expect(readBingxListings(signal(),(async()=>Response.json({code:100,msg:'blocked'})) as typeof fetch)).rejects.toThrow();
    await expect(readBingxListings(signal(),(async()=>Response.json({code:0,data:{}})) as typeof fetch)).rejects.toThrow();
  });
  it('excludes delisting, earn and untrusted article URLs',async()=>{
    expect(await readBingxListings(signal(),feed([
      {...fixtures.spot[0],title:'BingX Will Delist SELF'},
      {...fixtures.spot[0],title:'SELF Earn rewards'},
      {...fixtures.spot[0],url:'https://evil.example/en/support/articles/18534916248975'},
    ],[]))).toEqual([]);
  });
  it('keeps timezone-less and conflicting schedules unresolved',async()=>{
    for(const content of [fixtures.spot[0].content.replaceAll('(UTC+0)',''),fixtures.spot[0].content+'<p>SELF Trading Time: 2026-12-02, 07:00:00 (UTC+0)</p>']) {
      const [result]=await readBingxListings(signal(),feed([{...fixtures.spot[0],content}],[]));
      expect(result.events[0].startsAt).toBeNull();
      expect(result.review).toEqual(expect.any(String));
    }
  });
  it('does not preserve obsolete schedules in postponed or cancelled notices',async()=>{
    for(const title of ['Postponement of SELF Spot Listing','Cancellation of SELF Spot Listing','SELF Trading Has Been Postponed']) {
      const [result]=await readBingxListings(signal(),feed([{...fixtures.spot[0],title}],[]));
      expect(result.events).toEqual([]);
      expect(result.review).toEqual(expect.any(String));
    }
  });
  it('never obtains the market from the feed category or title',async()=>{
    const [result]=await readBingxListings(signal(),feed([{...fixtures.spot[0],content:'<p>Trading Pair(s): SELF/USDT</p><p>SELF Trading Time: 2026-12-01, 07:00:00 (UTC+0)</p>'}],[]));
    expect(result.events).toEqual([]);
    expect(result.review).toEqual(expect.any(String));
  });
  it('deduplicates bounded feeds and enforces response size limits',async()=>{
    let calls=0;
    const many=(async()=>{calls++;return Response.json({code:0,data:[fixtures.spot[0]]});}) as typeof fetch;
    expect(await readBingxListings(signal(),many)).toHaveLength(1);
    expect(calls).toBeLessThanOrEqual(8);
    await expect(readBingxListings(signal(),(async()=>new Response('x'.repeat(2_000_001))) as typeof fetch)).rejects.toThrow();
  });
  it('propagates caller cancellation',async()=>{
    const controller=new AbortController();controller.abort();
    await expect(readBingxListings(controller.signal,feed())).rejects.toThrow();
  });
});

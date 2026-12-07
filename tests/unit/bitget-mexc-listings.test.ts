import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {readBitgetListings} from '../../apps/server/src/listings/bitget.ts';
import {readMexcListings} from '../../apps/server/src/listings/mexc.ts';
import {normalizeVenueBody} from '../../apps/server/src/listings/bitget-mexc-common.ts';

const signal=()=>new AbortController().signal;
const bg={annId:'12560603902241',annTitle:'Bitget lists new perpetual futures',annType:'coin_listings',annSubType:'futures',annUrl:'https://www.bitget.com/en/support/articles/12560603902241',cTime:'1796291704000'};
const article=(content:string)=>`<script>window.__ZEUS_REACT_QUERY_STATE__ = ${JSON.stringify({queries:[{state:{data:{articleDetails:{contentId:bg.annId,content}}}}]})}</script>`;
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const mx=(content:string,title='MEXC to List ABC USDT-M Futures')=>`<a href="/announcements/article/new-listing-17827791540066"><h2>${title}</h2></a><time dateTime="2026-12-02T11:54:03.000Z"></time><p class="nHW4Mq_excerpt">${escape(content)}</p>`;

describe('Bitget and MEXC official listings',()=>{
  it('binds launched status to the named pair instead of another pair in the article',()=>{
    const row=normalizeVenueBody({id:'bitget:12345',url:'https://www.bitget.com/support/articles/12345',title:'New listing',publishTime:null},'<p>Bitget has listed ABCUSDT perpetual futures.</p><p>XYZUSDT perpetual futures will launch at 2026-12-10 12:00 UTC.</p>');
    expect(row.events.map(e=>[e.symbol,e.status])).toEqual([['ABCUSDT','launched'],['XYZUSDT','announced']]);
  });
  it('flags title postponements and cancellations even when the body has the old schedule',()=>{
    for(const title of ['[Postponed] ABC listing','[Cancelled] ABC listing','Postponement of the listing of ABC']) {
      const row=normalizeVenueBody({id:'bitget:12345',url:'https://www.bitget.com/support/articles/12345',title,publishTime:null},'<p>ABCUSDT perpetual futures will launch at 2026-12-10 12:00 UTC.</p>');
      expect(row).toMatchObject({events:[],review:expect.any(String)});
    }
  });
  it('does not classify a futures pair as spot from unrelated spot boilerplate',()=>{
    const row=normalizeVenueBody({id:'mexc:12345',url:'https://www.mexc.com/announcements/article/12345',title:'New listing',publishTime:null},'<p>ABC/USDT perpetual futures trading will open at 2026-12-10 12:00 UTC.</p><p>Learn more about spot trading.</p>');
    expect(row.events.some(e=>e.market==='spot')).toBe(false);
  });
  it('keeps contradictory dates unknown after a third repeated date',()=>{
    const row=normalizeVenueBody({id:'bitget:12345',url:'https://www.bitget.com/support/articles/12345',title:'New listing',publishTime:null},'<p>ABCUSDT perpetual futures trading will open at 2026-12-10 12:00 UTC.</p><p>ABCUSDT perpetual futures trading will open at 2026-12-10 13:00 UTC.</p><p>ABCUSDT perpetual futures trading will open at 2026-12-10 13:00 UTC.</p>');
    expect(row.events[0].startsAt).toBeNull();
    expect(row.review).toBeTruthy();
  });
  it('extracts verified public article bodies captured from both providers',async()=>{
    const body=readFileSync(new URL('../fixtures/listings/bitget-mexc-public-feed.html',import.meta.url),'utf8');
    const rows=await readMexcListings(signal(),async()=>new Response(body));
    expect(rows.flatMap(r=>r.events.map(e=>[e.symbol,e.market,e.startsAt]))).toEqual([
      ['TRBUSDT','spot',Date.UTC(2026,11,2,12,30)],['RITUALUSDT','perpetual',Date.UTC(2026,11,2,12)],
    ]);
    const fixture=JSON.parse(readFileSync(new URL('../fixtures/listings/bitget-public-article.json',import.meta.url),'utf8'));
    const bgRows=await readBitgetListings(signal(),async input=>String(input).includes('api.bitget.com')?Response.json({code:'00000',data:[bg]}):new Response(article(fixture.content)));
    expect(bgRows[0].events).toEqual([]);
    expect(bgRows[0].review).toBeTruthy();
  });
  it('binds vertical stock futures table columns without mixing symbols and launch times',async()=>{
    const body='<p>MEXC will launch stock Futures.</p><table><tr><th>Feature</th><th>Details</th><th>Details</th></tr><tr><td>Trading Pair</td><td>NTSKUSDT</td><td>DXCMUSDT</td></tr><tr><td>Listing Time</td><td>Dec 4, 2026, 11:50 (UTC)</td><td>Dec 4, 2026, 11:55 (UTC)</td></tr></table>';
    const rows=await readMexcListings(signal(),async()=>new Response(mx(body)));
    expect(rows[0].events.map(e=>[e.symbol,e.startsAt])).toEqual([['NTSKUSDT',Date.UTC(2026,11,4,11,50)],['DXCMUSDT',Date.UTC(2026,11,4,11,55)]]);
  });
  it('uses Bitget body perpetual pairs and never treats publication or date-only launches as exact launch time',async()=>{
    const fetcher:typeof fetch=async input=>String(input).includes('api.bitget.com')?Response.json({code:'00000',data:[bg]}):new Response(article('<p>Bitget listed ABCUSDT perpetual futures on December 3, 2026 (UTC+8).</p>'));
    const rows=await readBitgetListings(signal(),fetcher);
    expect(rows[0].announcement.id).toBe('bitget:'+bg.annId);
    expect(rows[0].announcement.url).toBe('https://www.bitget.com/support/articles/'+bg.annId);
    expect(rows[0].events).toEqual([{market:'perpetual',symbol:'ABCUSDT',status:'launched',startsAt:null,depositsAt:null}]);
  });
  it('reads MEXC SSR article excerpts and table launch time without using title times',async()=>{
    const content='<p>We announce the listing of ABCUSDT USDT-M Futures.</p><table><tr><th>Futures</th><th>Launch Time</th><th>Leverage</th></tr><tr><td>ABCUSDT</td><td>Dec 2, 2026, 12:00 (UTC)</td><td>20x</td></tr></table>';
    const rows=await readMexcListings(signal(),async()=>new Response(mx(content)));
    expect(rows).toHaveLength(1);
    expect(rows[0].announcement.id).toBe('mexc:17827791540066');
    expect(rows[0].events).toEqual([{market:'perpetual',symbol:'ABCUSDT',status:'announced',startsAt:Date.UTC(2026,11,2,12),depositsAt:null}]);
  });
  it('excludes copy trade, convert and delistings',async()=>{
    expect(await readMexcListings(signal(),async()=>new Response(mx('<p>ABCUSDT USDT-M Futures</p>','MEXC Copy Trade Now Supports ABC')))).toEqual([]);
    expect(await readBitgetListings(signal(),async()=>Response.json({code:'00000',data:[{...bg,annSubType:'copy_trading'}]}))).toEqual([]);
  });
  it('fails visibly for malformed feeds and marks unavailable articles for review',async()=>{
    await expect(readMexcListings(signal(),async()=>new Response('<html>Access denied</html>'))).rejects.toThrow();
    const rows=await readBitgetListings(signal(),async input=>String(input).includes('api.bitget.com')?Response.json({code:'00000',data:[bg]}):new Response('challenge'));
    expect(rows[0]).toMatchObject({events:[],articleUnavailable:true,review:expect.any(String)});
  });
  it('does not interpret risk disclaimers as an actual cancellation, but flags announced changes',async()=>{
    const body='<p>ABCUSDT USDT-M Futures listing</p><table><tr><th>Futures</th><th>Launch Time</th></tr><tr><td>ABCUSDT</td><td>Dec 2, 2026, 12:00 (UTC)</td></tr></table>';
    const normal=await readMexcListings(signal(),async()=>new Response(mx(body+'<p>Orders may be cancelled due to market volatility.</p>')));
    expect(normal[0].events).toHaveLength(1);
    const changed=await readMexcListings(signal(),async()=>new Response(mx(body+'<p>The listing has been postponed.</p>')));
    expect(changed[0]).toMatchObject({events:[],review:expect.any(String)});
  });
  it('rejects hostile Bitget source URLs and caps stream bodies',async()=>{
    await expect(readBitgetListings(signal(),async()=>Response.json({code:'00000',data:[{...bg,annUrl:'https://attacker.invalid/support/articles/'+bg.annId}]}))).rejects.toThrow('ссылка');
    await expect(readMexcListings(signal(),async()=>new Response('x'.repeat(3_000_001)))).rejects.toThrow('большой');
  });
  it('does not read pairs or launch times solely from a title, and leaves UTC offsets unknown',async()=>{
    const titleOnly=await readMexcListings(signal(),async()=>new Response(mx('<p>More details soon.</p>','MEXC to List ABCUSDT USDT-M Futures Dec 2, 2026, 12:00 (UTC)')));
    expect(titleOnly[0]).toMatchObject({events:[],review:expect.any(String)});
    const offset=await readMexcListings(signal(),async()=>new Response(mx('<p>We will list ABCUSDT perpetual futures at 2026-12-02 12:00 (UTC+8).</p>')));
    expect(offset[0].events[0].startsAt).toBeNull();
  });
});

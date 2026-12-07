import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {parseEvents,utc} from '../../apps/server/src/listings/gate-okx-common.ts';
import {readGateListings} from '../../apps/server/src/listings/gate.ts';
import {readOkxListings} from '../../apps/server/src/listings/okx.ts';
const fixture=JSON.parse(readFileSync(new URL('../fixtures/listings/gate-okx-official.json',import.meta.url),'utf8'));
const signal=()=>new AbortController().signal;
const gate=(data:unknown)=>`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({props:{pageProps:data}})}</script>`;
const okx=(data:unknown)=>`<script>parseData(${JSON.stringify(JSON.stringify({appContext:{initialProps:{sectionData:{articleList:{list:data}}}}}))}, 'appState')</script>`;
const fake=(index:string,article:string,status=200)=>(async (url:URL|string|Request)=>new Response(String(url).includes('/article/')||/\/help\/okx-/.test(String(url))?article:index,{status})) as typeof fetch;
describe('official Gate/OKX listing readers',()=>{
  it('Gate uses article spot schedule, excludes convert/withdrawal times and retains publication separately',async()=>{
    const [row]=await readGateListings(signal(),fake(gate({listData:{list:fixture.gateIndex}}),gate({detail:fixture.gateDetail})));
    expect(row.announcement.id).toBe('gate:103047');
    expect(row.announcement.publishTime).toBe(1796023599000);
    expect(row.events).toEqual([{market:'spot',symbol:'XTENUSDT',status:'announced',startsAt:Date.UTC(2026,10,30,15),depositsAt:null}]);
    expect(row.review).toBeNull();
  });
  it('OKX binds each explicit perpetual pair to its own UTC schedule',async()=>{
    const [row]=await readOkxListings(signal(),fake(okx(fixture.okxIndex),fixture.okxArticle));
    expect(row.announcement.id).toBe('okx:'+fixture.okxIndex[0].id);
    expect(row.events).toEqual(['IBIT','BITO'].map((base,index)=>({market:'perpetual',symbol:base+'USDT',status:'announced',startsAt:Date.UTC(2026,11,4,9,30+index*15),depositsAt:null})));
    expect(row.review).toBeNull();
  });
  it.each(['gate','okx'])('%s marks article failures for review without inventing from title or publication',async(provider)=>{
    const reader=provider==='gate'?readGateListings:readOkxListings;
    const feed=provider==='gate'?gate({listData:{list:fixture.gateIndex}}):okx(fixture.okxIndex);
    const [row]=await reader(signal(),fake(feed,'<title>Access denied</title>'));
    expect(row.events).toEqual([]);expect(row.articleUnavailable).toBe(true);expect(row.review).toBeTruthy();
  });
  it.each(['gate','okx'])('%s rejects feed challenges and HTTP errors',async(provider)=>{
    const reader=provider==='gate'?readGateListings:readOkxListings;
    await expect(reader(signal(),fake('Access denied',''))).rejects.toThrow();
    await expect(reader(signal(),fake('','',403))).rejects.toThrow();
  });
  it('does not interpret title pairs, deposit dates or pre-open as a launch',async()=>{
    const body='<article><p>ABC/USDT</p><p>Pre-open: 09:00 UTC on Dec 4, 2026</p><p>Deposits open at 08:00 UTC on Dec 4, 2026</p></article>';
    const [row]=await readOkxListings(signal(),fake(okx(fixture.okxIndex),body));
    expect(row.events).toEqual([]);expect(row.review).toBeTruthy();
  });
  it('ignores delistings and earn-only items before requesting articles',async()=>{
    const items=['OKX to delist ABC','OKX to enable Simple Earn'].map((title,i)=>({...fixture.okxIndex[0],id:'test-'+i,slug:'test-'+i,title}));
    let calls=0;const result=await readOkxListings(signal(),(async()=>{calls++;return new Response(okx(items));}) as typeof fetch);
    expect(result).toEqual([]);expect(calls).toBe(1);
  });
  it('rejects impossible dates, UTC offsets and pre-open ranges',()=>{
    for(const text of ['09:00 UTC on Feb 30, 2026','09:00 UTC+8 on Dec 4, 2026','09:00 - 10:00 UTC on Dec 4, 2026'])expect(utc(text)).toBeNull();
  });
  it('does not re-announce a postponed or cancelled article',()=>{
    expect(parseEvents('<p>ABC/USDT perpetual futures trading will open at 09:00 UTC on Dec 4, 2026.</p><p>The listing has been cancelled.</p>','okx')).toMatchObject({events:[],review:expect.any(String)});
  });
  it.each(['Postponed','Cancelled','Rescheduled'])('Gate checks %s in either feed or detail title even with the original valid schedule',async(status)=>{
    for(const changed of ['feed','detail']) {
      const feed=fixture.gateIndex.map((item:{title:string})=>({...item,title:changed==='feed'?`[${status}] ${item.title}`:item.title}));
      const detail={...fixture.gateDetail,title:changed==='detail'?`[${status}] ${fixture.gateDetail.title}`:fixture.gateDetail.title};
      const [row]=await readGateListings(signal(),fake(gate({listData:{list:feed}}),gate({detail})));
      expect(row.events).toEqual([]);expect(row.review).toBeTruthy();expect(row.articleUnavailable).not.toBe(true);
    }
  });
  it.each(['Postponed','Cancelled','Rescheduled'])('OKX checks %s in the feed title even with an original cached article',async(status)=>{
    const feed=fixture.okxIndex.map((item:{title:string})=>({...item,title:`[${status}] ${item.title}`}));
    const [row]=await readOkxListings(signal(),fake(okx(feed),fixture.okxArticle));
    expect(row.events).toEqual([]);expect(row.review).toBeTruthy();expect(row.articleUnavailable).not.toBe(true);
  });
  it('requires review for conflicting launch times instead of choosing one',()=>{
    const result=parseEvents('<p>ABC/USDT perpetual futures trading will open at 09:00 UTC on Dec 4, 2026.</p><p>ABC/USDT perpetual futures trading will open at 10:00 UTC on Dec 4, 2026.</p>','okx');
    expect(result.events).toHaveLength(1);expect(result.events[0].startsAt).toBeNull();expect(result.review).toBeTruthy();
  });
  it('propagates cancellation and bounds downloaded bodies',async()=>{
    const aborted=new AbortController();aborted.abort();
    await expect(readOkxListings(aborted.signal,fake(okx(fixture.okxIndex),fixture.okxArticle))).rejects.toThrow();
    await expect(readGateListings(signal(),fake('x'.repeat(2_000_001),''))).rejects.toThrow('Слишком большой');
  });
});

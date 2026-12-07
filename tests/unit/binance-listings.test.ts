import {describe,expect,it} from 'vitest';
import {readBinanceListings} from '../../apps/server/src/listings/binance.ts';

const spot={code:'a'.repeat(32),title:'Binance Will List Example (ABC) with Seed Tag Applied',releaseDate:Date.UTC(2026,10,25)};
const futures={code:'b'.repeat(32),title:'Binance Futures Will Launch Multiple USDⓈ-Margined TradFi Perpetual Contracts',releaseDate:spot.releaseDate};
const collateral={...spot,code:'c'.repeat(32),title:'Binance Will Add 5 bStocks Tokenized Securities as Collateral Asset'};
const text=(value:string)=>({node:'text',text:value});
const tag=(name:string,...child:object[])=>({node:'element',tag:name,child});
const p=(value:string)=>tag('p',text(value));
const body=(...child:object[])=>JSON.stringify({node:'root',child});
const index=(articles:object[],total=articles.length)=>Response.json({code:'000000',success:true,data:{catalogs:[{catalogId:48,total,articles}]}});
const detail=(code:string,content:string)=>Response.json({code:'000000',success:true,data:{code,body:content}});

describe('Binance public announcements',()=>{
  it('extracts actual bStocks and RWUSD spot launch times even alongside bots and promotion clauses',async()=>{
    const stocks={...spot,title:'Binance Exchange Adds GoPro (GPROB) and Reddit (RDDTB) bStocks Trading Pairs on Binance Spot/Convert - 2026-09-16'};
    const rwusd={...spot,code:'d'.repeat(32),title:'Binance Will List RWUSD and Introduce RWUSD Zero Trading Fee Promotion'};
    const descriptions=new Map([
      [stocks.code,body(p('To expand the list of trading choices offered on Binance Spot and enhance users’ trading experience, Binance Exchange will open trading at 2026-09-16 12:00 (UTC) and enable Spot Algo Trading Bots and Rebalancing Bots services for the bStocks GoPro (GPROB) and Reddit (RDDTB) trading pairs according to the following schedule:'),p('Trading pairs: GPROB/USDT and RDDTB/USDT'))],
      [rwusd.code,body(p('Binance will list RWUSD and open trading for the RWUSD/USDT pair at 2026-10-13 08:00 (UTC). To celebrate the launch, Binance is introducing a zero fee promotion for the trading pair.'),p('New Spot Trading Pair: RWUSD/USDT'))],
    ]);
    const feed=await readBinanceListings(new AbortController().signal,async input=>{
      const url=new URL(String(input));
      return url.pathname.endsWith('/list/query')?index([stocks,rwusd]):detail(url.searchParams.get('articleCode')!,descriptions.get(url.searchParams.get('articleCode')!)!);
    });
    expect(feed.flatMap(row=>row.events.map(event=>[event.symbol,event.startsAt]))).toEqual([
      ['GPROBUSDT',Date.UTC(2026,8,16,12)],['RDDTBUSDT',Date.UTC(2026,8,16,12)],['RWUSDUSDT',Date.UTC(2026,9,13,8)],
    ]);
  });
  it('honours the public site rate limit before attempting another request',async()=>{
    let requests=0;
    const fetcher:typeof fetch=async()=>{
      requests++;
      return new Response(null,{status:429,headers:{'retry-after':'60'}});
    };
    const signal=new AbortController().signal;
    await expect(readBinanceListings(signal,fetcher)).rejects.toThrow('Binance HTTP 429');
    await expect(readBinanceListings(signal,fetcher)).rejects.toThrow('Binance временно ограничил частоту запросов');
    expect(requests).toBe(1);
  });
  it('uses the English public article body and keeps separately scheduled futures contracts distinct',async()=>{
    const responses=new Map([
      [spot.code,body(p('Binance will list Example (ABC) and open trading for the following spot trading pairs on 2026-11-27 at 10:00 (UTC).'),
        p('New Spot Trading Pairs: ABC/USDT, ABC/USDC'),p('Deposits will open 2026-11-26 12:00 (UTC).'),
        p('Withdrawals will open 2026-11-28 12:00 (UTC).'))],
      [futures.code,body(tag('ul',tag('li',tag('p',tag('strong',text('2026-11-27 02:30 (UTC): ')),
        tag('a',text('XIAOMIUSDT')),text(' USDT-Priced Perpetual Contract&nbsp;'))),
        tag('li',p('2026-11-27 02:35 (UTC): HK1888USDT Quanto Perpetual Contract'))),
        p('Binance reserves the right to cancel this announcement.'),p('Promotion for ABCUSDT starts 2026-11-27 01:00 (UTC).'))],
    ]);
    const requested:string[]=[];
    const feed=await readBinanceListings(new AbortController().signal,async(input,options)=>{
      const url=new URL(String(input));
      expect(url.hostname).toBe('www.binance.com');
      expect(options?.redirect).toBe('error');
      if(url.pathname.endsWith('/list/query')) {
        expect(url.searchParams.get('catalogId')).toBe('48');
        return index([spot,futures,collateral,spot]);
      }
      const code=url.searchParams.get('articleCode')!;
      requested.push(code);
      return detail(code,responses.get(code)!);
    });
    expect(requested).toEqual([spot.code,futures.code]);
    expect(feed.map(item=>item.announcement.url)).toEqual([spot,futures].map(item=>'https://www.binance.com/en/support/announcement/detail/'+item.code));
    expect(feed.flatMap(item=>item.events.map(event=>[event.market,event.symbol,event.startsAt,event.status]))).toEqual([
      ['spot','ABCUSDT',Date.UTC(2026,10,27,10),'announced'],
      ['spot','ABCUSDC',Date.UTC(2026,10,27,10),'announced'],
      ['perpetual','XIAOMIUSDT',Date.UTC(2026,10,27,2,30),'announced'],
      ['perpetual','HK1888USDT',Date.UTC(2026,10,27,2,35),'announced'],
    ]);
  });

  it('uses explicit title pairs without guessing timestamps when detail is unavailable',async()=>{
    const article={...futures,title:'Binance Futures Will Launch USDⓈ-Margined XYZUSDT and RSTUSDC Perpetual Contracts (2026-11-27)'};
    const feed=await readBinanceListings(new AbortController().signal,async input=>String(input).includes('/list/')
      ? index([article,spot]) : new Response(null,{status:503}));
    expect(feed[0]).toMatchObject({articleUnavailable:true,events:[{symbol:'XYZUSDT',startsAt:null}]});
    expect(feed[1]).toMatchObject({articleUnavailable:true,events:[],review:expect.any(String)});
  });

  it('accepts the empty listing catalog and rejects unrelated successful responses',async()=>{
    const signal=new AbortController().signal;
    await expect(readBinanceListings(signal,async()=>index([]))).resolves.toEqual([]);
    await expect(readBinanceListings(signal,async()=>Response.json({code:'000000',success:true,data:{catalogs:[]}}))).rejects.toThrow();
  });

  it('keeps the newest catalog page when an older page times out',async()=>{
    const pages:string[]=[];
    const feed=await readBinanceListings(new AbortController().signal,async input=>{
      const url=new URL(String(input));
      if(url.pathname.endsWith('/detail/query')) return detail(spot.code,body(p('New Spot Trading Pairs: ABC/USDT')));
      const page=url.searchParams.get('pageNo')!;
      pages.push(page);
      if(page==='1') return index([spot],50);
      throw new DOMException('Request timed out','TimeoutError');
    });
    expect(pages).toEqual(['1','2']);
    expect(feed[0].events).toEqual([expect.objectContaining({symbol:'ABCUSDT',startsAt:null})]);
  });

  it('retries the first catalog page once on a network timeout',async()=>{
    let attempts=0;
    const feed=await readBinanceListings(new AbortController().signal,async()=>{
      if(++attempts===1) throw new DOMException('Request timed out','TimeoutError');
      return index([]);
    });
    expect(feed).toEqual([]);
    expect(attempts).toBe(2);
  });
});

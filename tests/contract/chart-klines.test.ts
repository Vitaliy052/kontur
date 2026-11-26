import {afterEach,expect,it,vi} from 'vitest';
import {binanceAdapter} from '../../apps/server/src/exchanges/binance/adapter.ts';
import {bybitAdapter} from '../../apps/server/src/exchanges/bybit/adapter.ts';

const midnight=1767225600000;
const symbol='BTCUSDT';
const frames=[
  ['1m','1',60_000],
  ['3m','3',180_000],
  ['5m','5',300_000],
  ['15m','15',900_000],
  ['1h','60',3_600_000],
  ['4h','240',14_400_000],
  ['1d','D',86_400_000],
] as const;

afterEach(()=>{
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(frames)('loads Binance %s chart candles with an exclusive cutoff',async(frame,_interval,duration)=>{
  const current=midnight+duration;
  const before=current+duration;
  vi.spyOn(Date,'now').mockReturnValue(current+1);
  const row=(openAt:number)=>[openAt,'100','104','98','101','2',openAt+duration-1,'205',2,'1','102','0'];
  vi.stubGlobal('fetch',async (url:URL)=>{
    expect(url.pathname).toBe('/fapi/v1/klines');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      symbol,interval:frame,endTime:String(before-1),limit:'2',
    });
    return Response.json([row(current),row(midnight),row(before)]);
  });

  const load=binanceAdapter().loadChartBars;
  expect(load).toBeTypeOf('function');
  const bars=await load?.(symbol,before,2,new AbortController().signal,frame);
  expect(bars?.map(({openAt,turnover,final})=>({openAt,turnover,final}))).toEqual([
    {openAt:midnight,turnover:'205',final:true},
    {openAt:current,turnover:'205',final:false},
  ]);
});

it.each(frames)('loads Bybit %s chart candles with an exclusive cutoff',async(frame,interval,duration)=>{
  const current=midnight+duration;
  const before=current+duration;
  vi.spyOn(Date,'now').mockReturnValue(current+1);
  const row=(openAt:number)=>[String(openAt),'100','104','98','101','2','205'];
  vi.stubGlobal('fetch',async (url:URL)=>{
    expect(url.pathname).toBe('/v5/market/kline');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      category:'linear',symbol,interval,end:String(before-1),limit:'2',
    });
    return Response.json({
      retCode:0,retMsg:'OK',result:{category:'linear',symbol,list:[row(before),row(current),row(midnight)]},
      retExtInfo:{},time:current+1,
    });
  });

  const load=bybitAdapter().loadChartBars;
  expect(load).toBeTypeOf('function');
  const bars=await load?.(symbol,before,2,new AbortController().signal,frame);
  expect(bars?.map(({openAt,turnover,final})=>({openAt,turnover,final}))).toEqual([
    {openAt:midnight,turnover:'205',final:true},
    {openAt:current,turnover:'205',final:false},
  ]);
});

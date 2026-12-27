import {afterEach,expect,it,vi} from 'vitest';
import {ChartNetwork} from '../../apps/server/src/exchanges/chart-network.ts';
import {RestClient} from '../../apps/server/src/exchanges/rest.ts';
import {sharedNativeRequests} from '../../apps/server/src/market/chart-history.ts';
import {missingOiWindow,oiPage} from '../../apps/web/src/features/chart/use-oi-archive.ts';
import {earlierLayerRange} from '../../apps/web/src/features/chart/use-chart-layers.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

it('skips empty overlay pages after a long offline interval',()=>{
  const step=60_000,span=1500*step;
  const bars=[{openAt:step},{openAt:2*step},{openAt:100*span}];
  expect(earlierLayerRange(bars,99*span,step,span)).toEqual({from:step,before:3*step});
  expect(earlierLayerRange(bars,step,step,span)).toBeUndefined();
});

it('bounds a cold 9-card grid plus visible mini charts, including duplicate readers and local reopens',async()=>{
  vi.useFakeTimers();
  const start=Date.UTC(2026,11,18,12,0,10);
  vi.setSystemTime(start);
  const network=new ChartNetwork();
  const step=frameMs('5m'),before=frameBucket(start,'5m')+step;
  const calls:{at:number;limit:number}[]=[];
  let active=0,peak=0,background=0,peakBackground=0;
  vi.stubGlobal('fetch',async(url:URL)=>{
    const limit=Number(url.searchParams.get('limit')),mini=limit===68;
    calls.push({at:Date.now()-start,limit});
    peak=Math.max(peak,++active);
    if(mini)peakBackground=Math.max(peakBackground,++background);
    await new Promise(resolve=>setTimeout(resolve,450));
    active--;
    if(mini)background--;
    return Response.json(Array.from({length:limit},(_,i)=>({
      openAt:before-(limit-i)*step,open:'100',high:'104',low:'99',close:'102',
      turnover:'20000',quality:'complete',final:i!==limit-1,revision:0,
    })));
  });
  // Independent clients remove adapter pacing. The global limiter must still hold.
  const source=sharedNativeRequests((_id,_end,count,_frame,signal,request)=>
    new RestClient('https://mock.invalid',600,network).get<Bar[]>('/bars?limit='+count,1,signal!,request),network);
  const keys=Array.from({length:15},(_,i)=>(i%2?'bybit':'binance')+':usdt-perp:COIN'+i+'USDT');
  const batch=keys.flatMap((id,i)=>Array.from({length:3},()=>source(id,before,i<9?250:68,'5m',undefined,{background:i>=9})));
  const all=Promise.all(batch);
  await vi.advanceTimersByTimeAsync(12_000);
  expect((await all).every(b=>b.length>=68)).toBe(true);
  expect(calls.filter(c=>c.limit===250)).toHaveLength(9);
  expect(calls.filter(c=>c.limit===68)).toHaveLength(6);
  expect(peak).toBe(2);
  expect(peakBackground).toBe(1);
  for(const [index,call] of calls.entries())expect(index+1).toBeLessThanOrEqual(2+3*call.at/1000);
  expect(network.stats().traffic.charts.bytes+network.stats().traffic.background.bytes).toBeLessThanOrEqual(128*1024+12*64*1024);
  network.setLocalOnly(true);
  for(const id of keys)expect(source.peek!(id,before,68,'5m')).toHaveLength(68);
  await Promise.allSettled(keys.map(id=>source(id,before,250,'5m')));
  expect(calls).toHaveLength(15);
  expect(network.stats()).toMatchObject({active:0,queued:0});
});
it('pages daily OI by the exchange sample limit without skipping a boundary',()=>{
  const step=frameMs('4h'),end=1200*step;
  const first=oiPage('1d',0,end);
  const second=oiPage('1d',0,first);
  expect([first,second,oiPage('1d',0,second)]).toEqual([700*step,200*step,0]);
  expect(oiPage('1d',0,end,true)).toBe(end-200*frameMs('5m'));
});


it('revisits a partial OI response behind 500 covered candles after backoff',()=>{
  const step=frameMs('1h'),before=1200*step;
  const points=Array.from({length:1200},(_,i)=>({time:i*step,base:'10',mark:null,markAt:null}))
    .filter(p=>p.time!==12*step&&p.time!==800*step);
  const pending=new Map([[800*step,300000]]);
  expect(missingOiWindow('1h',0,before,points,false,pending,100)).toEqual({from:12*step,before:13*step});
  expect(missingOiWindow('1h',0,before,points,false,pending,300000)).toEqual({from:800*step,before:801*step});
  expect(missingOiWindow('1h',0,before,[],true)).toEqual({from:before-200*frameMs('5m'),before});
});

it('skips covered OI and requests only the internal gap or a short tail',()=>{
  const step=frameMs('1h'),before=step*251;
  const points=Array.from({length:250},(_,i)=>({time:(i+1)*step,base:'10',mark:null,markAt:null}));
  expect(missingOiWindow('1h',step,before,points)).toBeUndefined();
  expect(missingOiWindow('1h',step,before,points.filter((_,i)=>i!==10))).toEqual({from:11*step,before:12*step});
  expect(missingOiWindow('1h',step,before,points.slice(0,-2))).toEqual({from:249*step,before});
});

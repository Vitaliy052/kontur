import {expect,it} from 'vitest';
import {chartFrames,frameMs,frameBucket} from '../../packages/contracts/src/time.ts';
import {projectLiveBars,signalBars} from '../../apps/web/src/features/chart/chart-data.ts';
import {loadNativeChartPage} from '../../apps/server/src/market/chart-history.ts';
import {createApp} from '../../apps/server/src/api/app.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';

const bar=(openAt:number,close:string,final=true):Bar=>({openAt,open:'1',high:close,low:'1',close,
  turnover:'5',quality:final?'complete':'partial',final,revision:0});
const day=Date.UTC(2026,10,25);

it('supports every chart timeframe on its native UTC candle boundaries',()=>{
  expect(chartFrames.map(frameMs)).toEqual([60000,180000,300000,900000,3600000,14400000,86400000]);
  expect(frameBucket(day+4*60000+17,'5m')).toBe(day);
  expect(frameBucket(day+4*60000+17,'1m')).toBe(day+4*60000);
  expect(frameBucket(day+17*3600000,'4h')).toBe(day+16*3600000);
});
it('uses native candles and fetches enough 1m history without crossing the requested cutoff',async()=>{
  const before=day+12*3600000;
  const calls:number[]=[];
  const result=await loadNativeChartPage({now:before+60000,before,limit:1440,days:30,frame:'1m',
    page:async(end:number,size:number)=>{
      calls.push(size);
      return Array.from({length:size},(_,i)=>bar(end-(size-i)*60000,'2'));
    }});
  expect(calls).toEqual([500,500,440]);
  expect(result.bars).toHaveLength(1440);
  expect(result.bars.at(-1)?.openAt).toBe(before-60000);
});
it('allows a bounded archive horizon for 250 four-hour candles',async()=>{
  const step=frameMs('4h'),id='binance:usdt-perp:TESTUSDT';
  const empty={instrumentId:id,bars:[],oi:[],liq:[],signals:[],status:'Наблюдение'};
  const app=createApp({origin:'http://127.0.0.1',ownerHash:'argon2id-v1$'+'0'.repeat(32)+'$'+'0'.repeat(64),secureCookie:false,
    sessions:{saveSession:async()=>{},getSession:async()=>({expiresAt:Date.now()+60_000,csrf:'test'}),deleteSession:async()=>{}},
    data:{bootstrap:async()=>{throw Error('not needed');},chart:async()=>empty,feed:async()=>[],
      chartArchive:async(_,before,limit,view)=>({...empty,...await loadNativeChartPage({
        now:day,before,limit:limit??250,days:view.days??30,frame:view.frame,
        page:async(end,size)=>Array.from({length:size},(_,i)=>bar(end-(size-i)*step,'2')),
      })})}});
  const request=(query:string)=>app.inject({url:'/api/chart?instrumentId='+id+query,cookies:{kontur_session:'0'.repeat(64)}});
  try{
    const url='&archive=1&frame=4h&limit=250&before='+day;
    expect((await request(url)).json().bars).toHaveLength(180);
    const extended=await request(url+'&days=43');
    expect(extended.statusCode).toBe(200);
    expect(extended.json().bars).toHaveLength(250);
    expect((await request(url+'&days=502')).statusCode).toBe(400);
    expect((await request('&days=43')).statusCode).toBe(400);
  }finally{await app.close();}
});
it('keeps confirmed history and omits the open snapshot candle when its last trade time is unknown',()=>{
  const at=day+5*60000;
  const history=[bar(day,'2'),bar(day+3*60000,'9'),bar(day+6*60000,'19')];
  const snapshot=[bar(day+3*60000,'3',false)];
  expect(signalBars(history,snapshot,at,'3m').map(x=>x.close)).toEqual(['2']);
  expect(signalBars([bar(day,'2'),bar(day+5*60000,'19')],snapshot,at,'5m').map(x=>x.close)).toEqual(['2']);
  expect(signalBars([bar(day+4*60000,'2')],snapshot,at,'1m').map(x=>x.close)).toEqual(['2']);
});
it('projects the last trade into its native timeframe without copying 3m volume',()=>{
  const from=day+5*60000;
  const bars=[bar(day,'2'),bar(from,'3',false)];
  const quote={price:'4',at:from+1000};
  expect(projectLiveBars(bars,quote,'5m')).toEqual([bars[0],{...bars[1],close:'4',high:'4'}]);
  const threeMinute=[bar(day,'2'),bar(day+3*60000,'3',false)];
  expect(projectLiveBars(threeMinute,quote,'3m')).toEqual([threeMinute[0],{...threeMinute[1],close:'4',high:'4'}]);
  const next=projectLiveBars(bars,{...quote,at:from+5*60000},'5m');
  expect(next.at(-1)).toMatchObject({openAt:from+5*60000,open:'4',close:'4',turnover:'0',quality:'partial'});
  const moved=projectLiveBars(bars,{...quote,price:'2.5',at:from+5*60000+100},'5m',next.at(-1));
  expect(moved.at(-1)).toMatchObject({open:'4',high:'4',low:'2.5',close:'2.5'});
  expect(projectLiveBars(bars,{...quote,at:from-1},'5m')).toBe(bars);
  const closed=[bar(day,'2'),bar(from,'3')];
  expect(projectLiveBars(closed,quote,'5m')).toBe(closed);
});

it('does not replace a newer native trade with an older quote in the same candle',()=>{
  const native={...bar(day,'109',false),lastTradeAt:day+50_000};
  expect(projectLiveBars([native],{at:day+10_000,price:'101'},'1m')).toEqual([native]);
});

it('uses the native observation watermark when the exchange omits exact trade times',()=>{
  const native=bar(day,'109',false);
  expect(projectLiveBars([native],{at:day+10_000,price:'101'},'1m',undefined,day+50_000)).toEqual([native]);
  expect(projectLiveBars([native],{at:day+50_000,price:'101'},'1m',undefined,day+50_000)).toEqual([native]);
});

it('still projects quotes newer than the native candle observation',()=>{
  const native=bar(day,'109',false);
  expect(projectLiveBars([native],{at:day+55_000,price:'111'},'1m',undefined,day+50_000).at(-1))
    .toMatchObject({close:'111',high:'111',low:'1'});
  expect(projectLiveBars([native],{at:day+65_000,price:'112'},'1m',undefined,day+50_000).at(-1))
    .toMatchObject({openAt:day+60_000,close:'112',turnover:'0',quality:'partial'});
});

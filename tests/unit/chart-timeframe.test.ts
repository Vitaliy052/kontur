import {expect,it} from 'vitest';
import {chartFrames,frameMs,frameBucket} from '../../packages/contracts/src/time.ts';
import {signalBars} from '../../apps/web/src/features/chart/chart-data.ts';
import {loadNativeChartPage} from '../../apps/server/src/market/chart-history.ts';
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
it('keeps confirmed history and omits the open snapshot candle when its last trade time is unknown',()=>{
  const at=day+5*60000;
  const history=[bar(day,'2'),bar(day+3*60000,'9'),bar(day+6*60000,'19')];
  const snapshot=[bar(day+3*60000,'3',false)];
  expect(signalBars(history,snapshot,at,'3m').map(x=>x.close)).toEqual(['2']);
  expect(signalBars([bar(day,'2'),bar(day+5*60000,'19')],snapshot,at,'5m').map(x=>x.close)).toEqual(['2']);
  expect(signalBars([bar(day+4*60000,'2')],snapshot,at,'1m').map(x=>x.close)).toEqual(['2']);
});

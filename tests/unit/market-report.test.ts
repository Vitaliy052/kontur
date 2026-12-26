import {expect,it} from 'vitest';
import {marketAnalysis,type Sample} from '../../tools/replay/market-report.ts';
import {MarketMetrics} from '../../apps/server/src/ops/metrics.ts';
import {densityDefaults,type HiddenDensity} from '../../packages/contracts/src/density.ts';

it('distinguishes maker labels from actual exclusions and counts a price only once across lifetimes',()=>{
  const report=marketAnalysis(),instrument='binance:usdt-perp:AAAUSDT';
  const wall:HiddenDensity={id:instrument+'/ask/101/1000',instrument,side:'ask',price:101,score:75,distance:1,amount:200000,reason:'mirror'};
  const sample:Sample={start:1000,now:2000,end:5000,cores:4,cpu:{user:1000,system:0},heap:0,
    sources:{},metrics:new MarketMetrics().snapshot(),config:{...densityDefaults,limit:1},version:1,
    feed:{asOf:2000,state:'live',ready:['AAAUSDT'],selected:['AAAUSDT'],shallow:[],missingPins:[],levels:[],hidden:[wall],
      total:1,checked:1,ranked:1,priority:1},withoutMaker:[]};
  report.add(sample);
  report.add({...sample,now:2500});
  expect(report.result()).toMatchObject({comparisons:1,diffs:0,unique:{maker:{prices:1}}});
  const replacement={...wall,id:instrument+'/ask/101/3000'};
  report.add({...sample,now:4000,cpu:{user:801000,system:0},feed:{...sample.feed!,asOf:4000,hidden:[replacement]},withoutMaker:[replacement.id]});
  const data=report.result();
  expect(data).toMatchObject({comparisons:2,diffs:1,firstFull:1,total:{processCpu:10},
    unique:{maker:{prices:1,episodes:2},blocked:{prices:1,episodes:1}}});
});

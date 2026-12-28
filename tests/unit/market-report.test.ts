import {expect,it} from 'vitest';
import {marketAnalysis,type Sample} from '../../tools/replay/market-report.ts';
import {MarketMetrics} from '../../apps/server/src/ops/metrics.ts';
import {densityDefaults,type HiddenDensity} from '../../packages/contracts/src/density.ts';

it('separates startup drops from later queue losses for each venue independently',()=>{
  const report=marketAnalysis(),metrics=new MarketMetrics();
  const live={state:'live' as const,active:100,selected:10,ready:0,unavailable:0};
  const add=(now:number,unavailable:number)=>{
    const sample:Sample={start:1000,now,end:8000,cores:4,cpu:{user:0,system:0},heap:0,version:1,
      sources:{binance:{...live,unavailable},bybit:{...live,unavailable:3}},metrics:metrics.snapshot()};
    report.add(sample);
  };
  metrics.drop('binance',9);
  add(2000,1);
  metrics.drop('binance',2);
  metrics.queue('binance',10,40);
  add(3000,0);
  metrics.drop('binance',1);
  metrics.queue('binance',0,0);
  add(4000,1);
  expect(report.result().queues).toMatchObject({
    binance:{initialCoverageSec:2,droppedThroughCoverage:11,droppedAfterCoverage:1,
      incompleteAfterCoverage:1,depth:{max:10},ageMs:{min:0}},
    bybit:{initialCoverageSec:null,droppedAfterCoverage:null,depth:null},
  });
});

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
  expect(data.outcomes.other).toMatchObject({episodes:1,sizeWentToZero:null,tradedAtPrice:null,unlisted:1});
  expect(data).toMatchObject({comparisons:2,diffs:1,firstFull:1,total:{processCpu:10},
    unique:{maker:{prices:1,episodes:2},blocked:{prices:1,episodes:1}}});
});

it('keeps missing coverage separate from a recorded removal and counts late evidence once',()=>{
  const report=marketAnalysis(),instrument='binance:usdt-perp:AAAUSDT';
  const row:HiddenDensity={id:'a',instrument,side:'ask',price:101,score:75,distance:1,amount:200000,reason:'mirror'};
  const sample:Sample={start:1000,now:2000,end:7000,cores:4,cpu:{user:1,system:0},heap:0,
    sources:{},metrics:new MarketMetrics().snapshot(),config:densityDefaults,version:1,
    feed:{asOf:2000,state:'live',ready:['AAAUSDT'],selected:['AAAUSDT'],shallow:[],missingPins:[],levels:[],
      hidden:[row,{...row,id:'b',price:102}],total:1,checked:1,ranked:1,priority:1},
    withoutMaker:['a','b'],observations:[]};
  report.add(sample);
  for(const now of [3000,4000,5000]){
    report.add({...sample,now,feed:{...sample.feed!,asOf:now,hidden:[{...row,id:'b',price:102}]},
      observations:[{id:'a',near:2200,zero:2500,touch:now>3000?2450:undefined}]});
  }
  report.add({...sample,now:6000,feed:{...sample.feed!,state:'reconnecting',ready:[],hidden:[],asOf:6000}});
  const data=report.result();
  expect(data.outcomes.excluded).toEqual({episodes:2,approached:1,tradedAtPrice:1,sizeWentToZero:1,withGaps:1,
    unlisted:0,stillObserved:0});
  expect(data.episodes).toMatchObject([{id:'a',end:'zero',touch:2450,gap:false},{id:'b',end:'gap',gap:true}]);
});

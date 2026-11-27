import {expect,it} from 'vitest';
import {chartPanels,chartPriceFormat,chartSignalMarkers,mergeChartOi} from '../../apps/web/src/features/chart/chart-data.ts';
import {intervalMs} from '../../packages/contracts/src/time.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';

const openAt=10*intervalMs;
const bar:Bar={openAt,open:'0.001203',high:'0.001208',low:'0.001202',close:'0.001207',turnover:'1234',
  final:true,revision:0,quality:'complete'};

it('shows individual signal markers at 1m and one marker per candle at 5m',()=>{
  const signals=[{id:'a',marketAt:openAt+1},{id:'b',marketAt:openAt+2},{id:'c',marketAt:openAt+60_001},
    {id:'d',marketAt:openAt+300_000},{id:'a',marketAt:openAt+1},{id:'outside',marketAt:openAt+600_000}];
  const bars=[bar,{...bar,openAt:openAt+60_000},{...bar,openAt:openAt+300_000}];
  expect(chartSignalMarkers(bars,signals,'1m').map(marker=>marker.id)).toEqual(['a','b','c','d']);
  expect(chartSignalMarkers(bars,signals,'5m').map(marker=>marker.time)).toEqual([openAt/1000,(openAt+300_000)/1000]);
});

it('preserves the quoted decimals and the exchange price step for small prices',()=>{
  expect(chartPriceFormat([bar],'0.00000100')).toEqual({type:'price',precision:6,minMove:0.000001});
  expect(chartPriceFormat([bar],'0.00001')).toEqual({type:'price',precision:6,minMove:0.000001});
  expect(chartPriceFormat([bar],undefined)).toEqual({type:'price',precision:6,minMove:0.000001});
});
it('keeps OI and both liquidation sides on the candlestick time scale',()=>{
  const ois=[{time:openAt+9000,base:'100',mark:null,markAt:null},{time:openAt+54000,base:'110',mark:null,markAt:null},
    {time:openAt+30000,base:'105',mark:null,markAt:null},{time:openAt+2*intervalMs,base:'499',mark:null,markAt:null}];
  const liqs=[{time:openAt,long:'80',short:'4'},{time:openAt+60000,long:'7',short:'11'}];
  expect(chartPanels([bar,{...bar,openAt:openAt+intervalMs}],ois,liqs)).toEqual({
    oi:[{time:openAt/1000,value:110},{time:(openAt+intervalMs)/1000}],
    long:[{time:openAt/1000,value:87},{time:(openAt+intervalMs)/1000}],
    short:[{time:openAt/1000,value:-15},{time:(openAt+intervalMs)/1000}],
  });
});

it('uses the latest OI value when merging a history summary with live samples',()=>{
  const ois=[
    {time:openAt+90_000,base:'105',mark:null,markAt:null,span:{firstAt:openAt+1000,open:'102',high:'120',low:'95'}},
    {time:openAt+100_000,base:'109',mark:null,markAt:null},
  ];
  expect(chartPanels([bar],ois,[]).oi).toEqual([{time:openAt/1000,value:109}]);
  const [summary,latest]=ois;
  const merged=mergeChartOi([summary],[{...latest,time:summary.time},latest]);
  expect(chartPanels([bar],merged,[]).oi).toEqual([{time:openAt/1000,value:109}]);
});

it('plots consecutive OI values and leaves an unsampled interval empty',()=>{
  const bars=Array.from({length:4},(_,i)=>({...bar,openAt:openAt+i*intervalMs}));
  const oi=[100,115,130].map((base,i)=>({time:openAt+(i===2?3:i)*intervalMs,base:String(base),mark:null,markAt:null}));
  expect(chartPanels(bars,oi,[]).oi).toEqual([
    {time:openAt/1000,value:100},
    {time:(openAt+intervalMs)/1000,value:115},
    {time:(openAt+2*intervalMs)/1000},
    {time:(openAt+3*intervalMs)/1000,value:130},
  ]);
});

it('keeps unsampled minutes empty when projecting OI',()=>{
  const bars=Array.from({length:6},(_,i)=>({...bar,openAt:openAt+i*60_000}));
  const oi=[
    {time:openAt,base:'100',mark:null,markAt:null},
    {time:openAt+300_000,base:'120',mark:null,markAt:null},
  ];
  const result=chartPanels(bars,oi,[],'1m').oi;
  expect(result[4]).toEqual({time:(openAt+240_000)/1000});
  expect(result[5]).toEqual({time:(openAt+300_000)/1000,value:120});
});

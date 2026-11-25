import {expect,it} from 'vitest';
import {chartPanels,chartPriceFormat} from '../../apps/web/src/features/chart/chart-data.ts';
import {intervalMs} from '../../packages/contracts/src/time.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';

const openAt=10*intervalMs;
const bar:Bar={openAt,open:'0.001203',high:'0.001208',low:'0.001202',close:'0.001207',turnover:'1234',
  final:true,revision:0,quality:'complete'};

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

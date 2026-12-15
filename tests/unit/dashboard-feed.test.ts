import {expect,it} from 'vitest';
import {createChartCache,retainCharts} from '../../apps/web/src/features/chart/chart-cache.ts';
import {parseServerMessage} from '../../apps/web/src/server-message.ts';
import type {Chart} from '../../packages/contracts/src/wire.ts';

const instrumentId='binance:usdt-perp:SOLUSDT';
const chart:Chart={instrumentId,bars:[],oi:[],liq:[],signals:[],status:'Наблюдение'};

it('retains the live instruments and at most one previous grid over many subscriptions',()=>{
  let charts:Record<string,Chart>={[instrumentId]:chart};
  for(let page=0;page<100;page++){
    const active=[instrumentId,...Array.from({length:8},(_,index)=>instrumentId+page+'A'+index)];
    charts=retainCharts(charts,active);
    for(const id of active.slice(1))charts[id]={...chart,instrumentId:id};
    expect(Object.keys(charts).length).toBeLessThanOrEqual(18);
    expect(charts[instrumentId]).toBe(chart);
    if(page>0)expect(charts[instrumentId+(page-1)+'A0']).toBeDefined();
  }
  expect(charts[instrumentId+'0A0']).toBeUndefined();
});

it('rejects invalid envelopes, cursors and nested feed data before updating the dashboard',()=>{
  const snapshot={type:'chart.snapshot',generation:1,chart};
  expect(parseServerMessage(JSON.stringify(snapshot))).toEqual(snapshot);
  const target={generation:1,instrumentId};
  const oi={time:1,base:'45',mark:null,markAt:null};
  const panels={type:'chart.panels',...target,oi};
  expect(parseServerMessage(JSON.stringify(panels))).toEqual(panels);
  const patch={type:'chart.patch',...target,bar:{openAt:180000,open:'1',high:'2',low:'1',close:'2',
    turnover:'0.000000000000000000000000001',final:false,revision:0,quality:'complete'}};
  expect(parseServerMessage(JSON.stringify(patch))).toEqual(patch);
  const invalid=[{type:'other'},{type:'feed.ready',cursor:-1},
    {type:'signal.created',signal:{seq:999}},{...snapshot,chart:{...chart,bars:[{}]}},
    {...snapshot,chart:{...chart,oi:[{...oi,base:'NaN'}]}},{type:'chart.patch',...target,bar:null},
    {type:'chart.panels',...target},{type:'price-alert.created',event:null},
    {type:'source.status',exchange:'binance',status:{state:'live'}}];
  for(const raw of [null,'{','null','[]',...invalid.map(value=>JSON.stringify(value))]){
    expect(parseServerMessage(raw)).toBeUndefined();
  }
});

it('keeps snapshots stable for unaffected instruments and detaches subscribers',()=>{
  const cache=createChartCache();
  const other={...chart,instrumentId:'bybit:usdt-perp:BTCUSDT'};
  cache.set(chart);
  const snapshots:(Chart|undefined)[]=[];
  const unsubscribe=cache.subscribe(()=>snapshots.push(cache.get(instrumentId)));
  cache.set(other);
  cache.set({...other,status:'История'});
  expect(snapshots[0]).toBe(chart);
  expect(snapshots[1]).toBe(chart);
  const updated={...chart,status:'История'};
  cache.set(updated);
  expect(snapshots[2]).toBe(updated);
  unsubscribe();
  cache.set(chart);
  expect(snapshots).toHaveLength(3);
});

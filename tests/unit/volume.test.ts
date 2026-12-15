import {expect,it} from 'vitest';
import {CandleSeries} from '../../apps/server/src/market/candles.ts';
import {evaluateVolume} from '../../apps/server/src/rules/volume.ts';
import {profile} from '../../packages/contracts/src/settings.ts';
import type {Bar,Trade} from '../../packages/contracts/src/market.ts';

const t=40*180000;
const history:Bar[]=Array.from({length:20},(_,i)=>({openAt:t+(i-20)*180000,open:'20',high:'20',low:'20',close:'20',
  turnover:i===0?'2000000':'20000',revision:0,final:true,quality:'complete'}));
const trade=(eventAt:number,tradeId:string,quoteTurnover:string):Trade=>({
  kind:'trade',instrumentId:'binance:usdt-perp:BTCUSDT',source:'aggTrade',quality:'complete',eventAt,receivedAt:eventAt,
  tradeId,price:'1',qtyBase:quoteTurnover,quoteTurnover});
it('shortens the correction window at peak load without double-counting replays',()=>{
  let overflows=0;
  const series=new CandleSeries([],t,()=>overflows++);
  for(let i=0;i<200_001;i++) series.apply(trade(t+Math.floor(i/2),String(i),'1'));
  expect(overflows).toBe(1);
  expect(series.current?.turnover).toBe('200001');
  expect(series.apply(trade(t+100000,'200000','1'))).toEqual([]);
  series.apply(trade(t,'0','1'));
  expect(series.current).toMatchObject({turnover:'200001',quality:'partial'});
  series.apply(trade(t+180000,'200001','2'));
  expect(series.current).toMatchObject({turnover:'2',quality:'complete'});
},20000);
it('triggers exactly at 400000 with median 20000 before close',()=>{
  const series=new CandleSeries(history,t);
  series.apply(trade(t+10_000,'1','399999'));
  expect(evaluateVolume(series.current!,series.before(t),profile.volume)).toBeNull();
  series.apply(trade(t+14_000,'2','1'));
  expect(evaluateVolume(series.current!,series.before(t),profile.volume)).toMatchObject({base:'20000',turnover:'400000',multiple:'20'});
  expect(evaluateVolume(series.current!,series.before(t),{...profile.volume,method:'mean'})).toBeNull();
  expect(series.apply(trade(t+14_000,'2','1'))).toEqual([]);
  expect(series.current?.turnover).toBe('400000');
});
it('marks the starting and interrupted candle partial; a fully observed next interval can become ready',()=>{
  const series=new CandleSeries(history,t+1);
  series.apply(trade(t+1,'1','400000'));
  expect(series.current?.quality).toBe('partial');
  series.interrupt(t+180001);
  series.apply(trade(t+180002,'2','400000'));
  expect(series.current?.quality).toBe('partial');
  series.apply(trade(t+360001,'3','400000'));
  expect(series.current?.quality).toBe('complete');
  expect(evaluateVolume(series.current!,series.before(t+360000),profile.volume)).toBeNull();
});
it('can use a previously partial closed bar after authoritative REST recovery',()=>{
  const series=new CandleSeries(history,t+1);
  series.apply(trade(t+20,'1','500000'));
  series.apply(trade(t+180020,'2','400000'));
  expect(evaluateVolume(series.current!,series.before(t+180000),profile.volume)).toBeNull();
  const restored=series.mergeHistory([{...history[1],openAt:t}]);
  expect(restored[0]).toMatchObject({openAt:t,quality:'complete',final:true,revision:3});
  expect(evaluateVolume(series.current!,series.before(t+180000),profile.volume)).toMatchObject({turnover:'400000'});
});
it('can cross after a nonqualifying late correction while preserving the earliest price',()=>{
  const series=new CandleSeries(history,t);
  series.apply({...trade(t+5000,'1','395000'),price:'100'});
  series.apply({...trade(t+4000,'2','1'),price:'99'});
  expect(series.current).toMatchObject({open:'99',close:'100',quality:'corrected'});
  expect(evaluateVolume(series.current!,series.before(t),profile.volume)).toBeNull();
  series.apply(trade(t+6000,'3','4999'));
  expect(evaluateVolume(series.current!,series.before(t),profile.volume)).toMatchObject({turnover:'400000'});
});

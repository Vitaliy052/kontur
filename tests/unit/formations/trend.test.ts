import {expect,it} from 'vitest';
import {detectTrend} from '../../../apps/server/src/market/formations/trend.ts';
import {trendBars} from '../../../apps/web/src/features/formations/formation-overlay.ts';
import {bar} from './fixture.ts';

// Points are minutes and closing prices.
function path(...points:[number,number][]){
  return points.flatMap(([end,to],i)=>{
    if(!i)return [{at:end*60000,close:to}];
    const [start,from]=points[i-1];
    return Array.from({length:end-start},(_,j)=>({
      at:(start+j+1)*60000,close:from+(to-from)*(j+1)/(end-start),
    }));
  });
}
it('distinguishes a new run, a stair-step trend, a pullback and renewed highs',()=>{
  const rows=path([0,75],[50,75],[65,78],[90,85],[98,81],[150,98],[170,90],[190,101]);
  const at=(i:number)=>detectTrend(rows.slice(0,i+1));
  expect(at(65)).toMatchObject({direction:'up',stage:'early',startAt:50*60000});
  expect(at(150)).toMatchObject({stage:'active',age:100});
  expect(at(170)).toMatchObject({stage:'pullback',extremeAt:150*60000,sinceExtreme:20});
  expect(at(170)?.move).toBeCloseTo(100*23/75);
  expect(at(170)?.change).toBeCloseTo(20);
  expect(at(190)).toMatchObject({stage:'active',extremeAt:190*60000});
});
it('keeps the larger move during a deep retracement, then lets a reversal take over',()=>{
  const rows=path([0,38],[140,47],[200,47],[300,58],[440,46],[490,40]);
  expect(detectTrend(rows.slice(0,441))).toMatchObject({direction:'up',stage:'pullback'});
  expect(detectTrend(rows)).toMatchObject({direction:'down',stage:'active'});
});
it('finds a slide after a flat stretch and separates a selloff from the subsequent range',()=>{
  expect(detectTrend(path([0,54],[300,54],[390,42],[395,43]))).toMatchObject({direction:'down',stage:'active',age:95});
  const crash=path([0,60],[30,55],[31,34],[100,20],[120,25],[250,25],[300,25]);
  expect(detectTrend(crash.slice(0,251))).toMatchObject({direction:'down',stage:'pause',sinceExtreme:150});
  expect(detectTrend(crash)).toBeUndefined();
});
it('recognizes consolidation even if prices occasionally edge to a new high',()=>{
  expect(detectTrend(path([0,9],[8,12],[25,13],[60,12.9],[85,13.01]))).toMatchObject({stage:'pause'});
});
it('accepts a clean fast run early, but waits for confirmation of a shallow pullback',()=>{
  const rows=path([0,100],[7,105],[8,104],[9,104.9],[10,104],[11,103.9],[12,105.3],[13,103.7]);
  const stage=(i:number)=>detectTrend(rows.slice(0,i+1))?.stage;
  expect(stage(6)).toBeUndefined();
  expect(stage(7)).toBe('early');
  expect(stage(8)).toBe('early');
  expect(stage(9)).toBe('early');
  expect(stage(11)).toBe('pullback');
  expect(stage(12)).toBe('early');
  expect(stage(13)).toBe('pullback');
  expect(detectTrend(path([0,100],[7,103.9]))).toBeUndefined();
});
it('rejects a lone jump, a noisy range, tiny drift and an old move',()=>{
  expect(detectTrend(path([0,10],[30,10],[31,15],[100,15]))).toBeUndefined();
  expect(detectTrend(Array.from({length:200},(_,i)=>({at:i*60000,close:100+i*.04+3*Math.sin(i*2)})))).toBeUndefined();
  expect(detectTrend(path([0,100],[120,102]))).toBeUndefined();
  expect(detectTrend(path([0,100],[120,107],[240,107]))).toBeUndefined();
});
it('gives a fresh opposing run priority once it retraces most of the previous leg',()=>{
  const rows=path([0,107],[42,100],[49,104.45]);
  expect(detectTrend(rows.slice(0,48))).toMatchObject({direction:'down',stage:'pullback'});
  expect(detectTrend(rows)).toMatchObject({direction:'up',stage:'early'});
});
it('uses exchange buckets for prices and turnover, leaving only the last candle live',()=>{
  const bars=[bar(2),bar(3,98,101,103,99),bar(4,97,102,105),bar(5,99,104,104),bar(6),{...bar(7),final:false}];
  expect(trendBars(bars)).toMatchObject([
    {openAt:180000,open:'99',low:'97',high:'105',close:'104',turnover:'45000',final:true},
    {openAt:360000,turnover:'30000',final:false},
  ]);
  expect(trendBars([bar(3),bar(5),bar(6)])).toEqual([]);
});

import {expect,it,vi} from 'vitest';
import {fetchChartArchive,mergeChartSnapshot,needsChartHistory} from '../../apps/web/src/features/chart/chart-data.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';
import type {Chart} from '../../packages/contracts/src/wire.ts';
const step=180000,now=10000*step;
it('rejects another instrument on older pages and tail reads before merging',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json(page([bar(now)])));
  const id='binance:usdt-perp:ETHUSDT';
  try{
    await expect(fetchChartArchive(id,now,undefined,'1m')).rejects.toThrow('другого инструмента');
    await expect(fetchChartArchive(id,undefined,undefined,'1m',undefined,3)).rejects.toThrow('другого инструмента');
  }finally{vi.unstubAllGlobals();}
});
const bar=(openAt:number,options:Partial<Bar>={}):Bar=>({openAt,open:'900',high:'901',low:'899',close:'900',turnover:'1',final:true,quality:'complete',revision:0,...options});
const page=(bars:Bar[],unavailable=false):Chart=>({instrumentId:'binance:usdt-perp:ANYUSDT',bars,oi:[],liq:[],signals:[],status:'История',history:{nextBefore:null,asOf:now,unavailable}});
it('does not reintroduce the two-day-old snapshot before a successfully loaded recent window',()=>{
  const recent=Array.from({length:99},(_,i)=>bar(now-(99-i)*step));
  const stale=Array.from({length:242},(_,i)=>bar(now-(1200-i)*step,{close:'800'}));
  const live=bar(now,{final:false,lastTradeAt:now+1});
  expect(mergeChartSnapshot(page(recent),[...stale,live],'3m')).toEqual([...recent,live]);
});
it('keeps archive bars and merges legitimate newer live revisions inside the covered window',()=>{
  const a=bar(now-step),b=bar(now,{final:false,revision:1}),update={...b,revision:2,close:'902'};
  expect(mergeChartSnapshot(page([a,b]),[update],'3m')).toEqual([a,update]);
});
it('retains cached observations with a warning-capable unavailable page instead of discarding them',()=>{
  const cached=bar(now-1000*step);
  expect(mergeChartSnapshot(page([],true),[cached],'3m')).toEqual([cached]);
  expect(mergeChartSnapshot(undefined,[cached],'3m')).toEqual([cached]);
});
it('does not extend an authoritative empty/new-listing history with unrelated older candles',()=>{
  const cached=bar(now-1000*step),live=bar(now,{final:false});
  expect(mergeChartSnapshot(page([]),[cached,live],'3m')).toEqual([live]);
  expect(mergeChartSnapshot(page([bar(now-step)]),[cached,live],'3m')).toEqual([bar(now-step),live]);
});
it('retains a genuine internal upstream gap and does not invent a candle to close it',()=>{
  const bars=[bar(now-3*step),bar(now-step)];
  expect(mergeChartSnapshot(page(bars),[],'3m')).toEqual(bars);
});
it('repairs a loaded snapshot with an older gap even if its last visible candles are contiguous',()=>{
  const recent=Array.from({length:100},(_,i)=>bar(now-(99-i)*step));
  expect(needsChartHistory([bar(now-1000*step),...recent],'3m',96,now)).toBe(true);
});

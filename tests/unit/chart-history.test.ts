import {expect,it,vi} from 'vitest';
import {loadChartPage} from '../../apps/server/src/market/chart-history.ts';
import {intervalMs} from '../../packages/contracts/src/time.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';

const now=20000*intervalMs+30_000;
const current=20000*intervalMs;
const make=(openAt:number,quality:Bar['quality']='complete',final=true):Bar=>({openAt,
  open:'1.01',high:'1.05',low:'1.00',close:'1.03',turnover:'2000',quality,final,revision:0});
it('fills a day from the exchange when the local database has only 200 closed bars and preserves the open bar',async()=>{
  const cached=Array.from({length:200},(_,i)=>make(current-(200-i)*intervalMs));
  const live=make(current,'partial',false);
  const page=vi.fn(async(before:number,limit:number)=>Array.from({length:limit},(_,i)=>make(before-(limit-i)*intervalMs)));
  const result=await loadChartPage([...cached,live],{now,limit:500,days:30,page});
  expect(page).toHaveBeenCalledExactlyOnceWith(current-200*intervalMs,299);
  expect(result.bars).toHaveLength(500);
  expect(result.bars.at(-1)).toEqual(live);
  expect(result.history.nextBefore).toBe(current-499*intervalMs);
  const prior=await loadChartPage([],{now,before:result.history.nextBefore!,limit:500,days:30,page});
  expect(prior.bars.at(-1)?.openAt).toBe(result.bars[0].openAt-intervalMs);
});
it('fetches only the missing internal slots, latest first, without erasing confirmed prices',async()=>{
  const rows=Array.from({length:250},(_,i)=>make(current-(250-i)*intervalMs));
  const page=vi.fn(async(before:number,limit:number)=>rows.filter(b=>b.openAt>=before-limit*intervalMs&&b.openAt<before));
  const {bars}=await loadChartPage(rows.filter((_,i)=>![13,14,220].includes(i)),{now,before:current,limit:250,days:30,page});
  expect(page.mock.calls).toEqual([[rows[221].openAt,1],[rows[15].openAt,2]]);
  expect(bars).toEqual(rows);
  page.mockClear();
  await loadChartPage(rows.filter((_,i)=>i%2===0),{now,before:current,limit:250,days:30,page});
  expect(page.mock.calls.length).toBeLessThanOrEqual(3);
});
it('avoids REST for complete local pages and stops at the thirty-day boundary',async()=>{
  const floor=current-14400*intervalMs;
  const page=vi.fn();
  const before=floor+2*intervalMs;
  const result=await loadChartPage([make(floor),make(floor+intervalMs)],{now,before,limit:500,days:30,page});
  expect(page).not.toHaveBeenCalled();
  expect(result.history.nextBefore).toBeNull();
  expect(result.bars).toHaveLength(2);
  expect((await loadChartPage([make(floor-intervalMs)],{now,before:floor,limit:500,days:30,page})).bars).toEqual([]);
});
it('uses only closed exchange bars and keeps cached prices when the exchange is unavailable',async()=>{
  const before=current-intervalMs;
  const cached=make(before-intervalMs);
  const result=await loadChartPage([cached],{now,before,limit:500,days:30,page:async()=>{throw Error('429');}});
  expect(result.bars).toEqual([cached]);
  expect(result.history.unavailable).toBe(true);
  const partial=make(before-intervalMs,'partial');
  const upstream=make(before-intervalMs);
  const recovered=await loadChartPage([partial],{now,before,limit:500,days:30,page:async()=>[upstream,make(before,'partial',false)]});
  expect(recovered.bars).toEqual([upstream]);
  // A short successful page cannot prove that older history does not exist.
  expect(recovered.history.nextBefore).toBe(before-intervalMs);
});

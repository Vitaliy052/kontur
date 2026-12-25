import {expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {archive} from '../../../tools/formations/archive.ts';

const bar=(n:number)=>({openAt:n*60000,open:'2',high:'3',low:'1',close:'2',turnover:'100',quality:'complete' as const,final:true,revision:0});
it('isolates conflicting minutes, holes, invalid ranges, partial tail and repeated pages',async()=>{
  const read=vi.fn(async()=>[bar(2),bar(2),bar(3),{...bar(3),close:'1'}, {...bar(4),high:'1'},bar(6),{...bar(7),final:false}]);
  const result=await archive(read,'BTCUSDT',0,480000,new AbortController().signal);
  expect(result.bars.map(b=>b.openAt)).toEqual([120000,360000]);
  expect(result.gaps).toEqual([[0,120000],[180000,360000],[420000,480000]]);
  expect(read).toHaveBeenCalledTimes(2);
});
it('reuses verified local history and respects cancellation',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'kontur-'));
  try{
    const read=vi.fn(async()=>[bar(1),bar(2)]);
    const args=[read,'BTCUSDT',60000,180000,new AbortController().signal,dir] as const;
    expect((await archive(...args)).bars).toHaveLength(2);
    expect((await archive(...args)).gaps).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    await expect(archive(read,'BTCUSDT',0,60000,AbortSignal.abort())).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(1);
  }finally{await rm(dir,{recursive:true});}
});

import {randomUUID} from 'node:crypto';
import {mkdir,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {watchLocalStop} from '../../apps/server/src/local-stop.ts';

it('accepts a stop during startup only for the matching local launch',async()=>{
  const dir='output/local-stop',id=randomUUID().replaceAll('-','');
  await mkdir(dir,{recursive:true});
  const file=join(dir,'kontur-stop-'+id);
  await writeFile(file,'');
  const stop=vi.fn();
  const other=watchLocalStop(['--local-stop='+'0'.repeat(32)],stop,dir);
  try{
    expect(watchLocalStop([],stop,dir)).toBeUndefined();
    expect(watchLocalStop(['--local-stop=../other'],stop,dir)).toBeUndefined();
    expect(stop).not.toHaveBeenCalled();
    watchLocalStop(['--local-stop='+id],stop,dir);
    await expect.poll(()=>stop.mock.calls.length).toBe(1);
  }finally{other?.();await unlink(file);}
});

it('stops an already running local process when its own request appears',async()=>{
  const dir='output/local-stop',id=randomUUID().replaceAll('-','');
  const file=join(dir,'kontur-stop-'+id);
  await mkdir(dir,{recursive:true});
  const stop=vi.fn();
  const cancel=watchLocalStop(['--local-stop='+id],stop,dir);
  try{
    expect(stop).not.toHaveBeenCalled();
    await writeFile(file,'');
    await expect.poll(()=>stop.mock.calls.length,{timeout:4000}).toBe(1);
  }finally{cancel?.();await unlink(file);}
});

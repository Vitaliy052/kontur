import {expect,it,vi} from 'vitest';
import {schedulePrune} from '../../apps/server/src/storage/pruning.ts';

it('waits for the running prune, retries a failure in one minute and schedules the next hour on success',async()=>{
  const first=Promise.withResolvers<void>();
  const run=vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
  const error=vi.fn();
  const clock=vi.spyOn(Date,'now').mockReturnValue(0);
  try {
    const task=schedulePrune(run,3600_000,error);
    const tick=(now:number)=>{clock.mockReturnValue(now);task.tick(now);};
    tick(59_999);
    expect(run).not.toHaveBeenCalled();
    tick(60_000);
    tick(120_000);
    expect(run).toHaveBeenCalledTimes(1);
    const draining=task.drain();
    first.reject(Error('timeout'));
    await draining;
    expect(error).toHaveBeenCalledOnce();
    tick(179_999);
    expect(run).toHaveBeenCalledTimes(1);
    tick(180_000);
    await task.drain();
    tick(180_000+3599_999);
    expect(run).toHaveBeenCalledTimes(2);
    tick(180_000+3600_000);
    await task.drain();
    expect(run).toHaveBeenCalledTimes(3);
  } finally {clock.mockRestore();}
});

import {expect,it,vi} from 'vitest';
import {withTimeout} from '../../apps/web/src/request-signal.ts';

it('forwards cancellation and timeout reasons without native AbortSignal.any',()=>{
  const timeout=new AbortController();
  const native=AbortSignal;
  vi.stubGlobal('AbortSignal',{timeout:()=>timeout.signal});
  try{
    const first=new AbortController(),second=new AbortController();
    const cancelled=withTimeout(first.signal,5000);
    const expired=withTimeout(second.signal,5000);
    first.abort('hidden');
    expect(cancelled.reason).toBe('hidden');
    expect(withTimeout(first.signal,5000)).toBe(first.signal);
    expect(expired.aborted).toBe(false);
    timeout.abort('deadline');
    expect(expired.reason).toBe('deadline');
    expect(cancelled.reason).toBe('hidden');
    expect(second.signal.aborted).toBe(false);
  }finally{vi.unstubAllGlobals();}
  expect(AbortSignal).toBe(native);
});

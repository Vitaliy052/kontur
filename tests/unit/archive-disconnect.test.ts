import {EventEmitter} from 'node:events';
import type {FastifyReply} from 'fastify';
import {expect,it,vi} from 'vitest';
import {whileConnected} from '../../apps/server/src/api/client-signal.ts';

it('releases a disconnected archive request after a bounded handover and live requests immediately',async()=>{
  vi.useFakeTimers();
  try{
    for(const grace of [0,200]){
      const raw=new EventEmitter();
      const gate=Promise.withResolvers<void>();
      let signal!:AbortSignal;
      const task=whileConnected({raw} as unknown as FastifyReply,s=>{signal=s;return gate.promise;},grace);
      raw.emit('close');
      if(grace){
        vi.advanceTimersByTime(grace-1);
        expect(signal.aborted).toBe(false);
        vi.advanceTimersByTime(1);
      }
      expect(signal.aborted).toBe(true);
      gate.resolve();await task;
      expect(raw.listenerCount('close')).toBe(0);
    }
  }finally{vi.useRealTimers();}
});

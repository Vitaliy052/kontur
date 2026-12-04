import {expect,it,vi} from 'vitest';
import {notificationSounds,playTone} from '../../apps/web/src/notification-audio.ts';

it('honours silence and scales amplitude independently of the selected tone',()=>{
  const ramp=vi.fn(),start=vi.fn();
  const node=()=>({connect:()=>({connect(){}}),disconnect(){}});
  const context={currentTime:0,destination:{},createOscillator:()=>({...node(),frequency:{value:0},start,stop(){}}),
    createGain:()=>({...node(),gain:{setValueAtTime(){},exponentialRampToValueAtTime:ramp}})} as unknown as AudioContext;
  expect(playTone(context,'bell',0)).toBe(0);
  expect(start).not.toHaveBeenCalled();
  expect(playTone(context,'bell',.25)).toBeGreaterThan(0);
  expect(ramp.mock.calls.some(([amplitude])=>amplitude===.0375)).toBe(true);
  ramp.mockClear();playTone(context,'deepBell',1);
  expect(ramp.mock.calls.filter(([value])=>value>.0001).every(([value])=>value===.15)).toBe(true);
  expect(Object.keys(notificationSounds)).toEqual(expect.arrayContaining(['double','bell','single','rising','chimes','falling','glass','deepBell','wood','pulse']));
});

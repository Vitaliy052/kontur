import {expect,it,vi} from 'vitest';
import {notificationSounds,playTone} from '../../apps/web/src/notification-audio.ts';

it('honours silence and scales amplitude independently of the selected tone',()=>{
  const ramp=vi.fn(),start=vi.fn();
  const node=()=>({connect:()=>({connect(){}}),disconnect(){}});
  const context={currentTime:0,destination:{},createOscillator:()=>({...node(),frequency:{value:0},start,stop(){}}),
    createGain:()=>({...node(),gain:{setValueAtTime(){},linearRampToValueAtTime:ramp}})} as unknown as AudioContext;
  for(const volume of [0,-1,NaN,Infinity])expect(playTone(context,'bell',volume)).toBe(0);
  expect(start).not.toHaveBeenCalled();
  for(const volume of [.01,.25,.5,.75,1,1.5]){
    ramp.mockClear();
    expect(playTone(context,'double',volume)).toBeGreaterThan(0);
    expect(Math.max(...ramp.mock.calls.map(([value])=>value))).toBeCloseTo(.96*Math.min(1,volume)**2.4,8);
    expect(ramp.mock.calls.at(-1)?.[0]).toBe(0);
  }
  expect(Object.keys(notificationSounds)).toEqual(expect.arrayContaining(['double','bell','single','rising','chimes','falling','glass','deepBell','wood','pulse']));
});

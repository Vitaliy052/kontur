import {expect,it} from 'vitest';
import {anchoredRange,wheelSteps} from '../../apps/web/src/features/chart/wheel-zoom.ts';

it('keeps the fractional candle below the mouse stationary and reverses the zoom',()=>{
  const range={from:-13.43,to:225.8};
  const count=range.to-range.from+1;
  for(const ratio of [0,.16,.5,.92,1]){
    const next=anchoredRange(range,123.78,ratio);
    expect(next.to-next.from+1).toBeCloseTo(123.78,8);
    expect(next.from+123.78*ratio).toBeCloseTo(range.from+count*ratio,8);
    const back=anchoredRange(next,count,ratio);
    expect(back.from).toBeCloseTo(range.from,8);
    expect(back.to).toBeCloseTo(range.to,8);
  }
});
it('preserves fractional trackpad steps, normalizes lines and caps wheel bursts',()=>{
  expect(wheelSteps(3,0)).toBeCloseTo(.03);
  expect(wheelSteps(-3,1)).toBeCloseTo(-.96);
  expect(wheelSteps(1,2)).toBeCloseTo(1.2);
  expect(wheelSteps(5000,0)).toBe(3);
});

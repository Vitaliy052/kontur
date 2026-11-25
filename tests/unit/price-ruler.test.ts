import {expect,it} from 'vitest';
import {priceChangeLabel} from '../../apps/web/src/features/chart/price-ruler.ts';

it('measures from the pressed price and updates for either direction, including small quote prices',()=>{
  expect(priceChangeLabel(0.004,0.0044)).toBe('+10,00 %');
  expect(priceChangeLabel(0.004,0.0036)).toBe('-10,00 %');
  expect(priceChangeLabel(0.004,0.004)).toBe('0,00 %');
});

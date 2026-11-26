import {expect,it} from 'vitest';
import {elapsedLabel,priceChangeLabel} from '../../apps/web/src/features/chart/price-ruler.ts';

it('measures from the pressed price and updates for either direction, including small quote prices',()=>{
  expect(priceChangeLabel(0.004,0.0044)).toBe('+10,00 %');
  expect(priceChangeLabel(0.004,0.0036)).toBe('-10,00 %');
  expect(priceChangeLabel(0.004,0.004)).toBe('0,00 %');
});

it('shows elapsed market time in either drag direction',()=>{
  expect(elapsedLabel(0,93_780_000)).toBe('1 д 2 ч 3 мин');
  expect(elapsedLabel(90_000,0)).toBe('1 мин 30 с');
  expect(elapsedLabel(1000,1000)).toBe('0 с');
});

import {expect,it} from 'vitest';
import {elapsedLabel,priceChangeLabel,rangeTurnover} from '../../apps/web/src/features/chart/price-ruler.ts';

it('measures from the pressed price and updates for either direction, including small quote prices',()=>{
  expect(priceChangeLabel(0.004,0.0044)).toBe('+10,00 %');
  expect(priceChangeLabel(0.004,0.0036)).toBe('-10,00 %');
  expect(priceChangeLabel(0.004,0.004)).toBe('0,00 %');
});

it('shows elapsed market time in either drag direction',()=>{
  expect(elapsedLabel(0,93_780_000)).toBe('26 ч 3 мин');
  expect(elapsedLabel(90_000,0)).toBe('1 мин');
  expect(elapsedLabel(1000,1000)).toBe('0 мин');
  expect(elapsedLabel(0,59_999)).toBe('0 мин');
  expect(elapsedLabel(0,7_200_000)).toBe('2 ч');
});

it('sums only real candles inside and including the selected time slots',()=>{
  const candles=[{openAt:0,turnover:'1000.20'},{openAt:180_000,turnover:'2000.30'},
    {openAt:540_000,turnover:'5000'},{openAt:720_000,turnover:'0'}];
  expect(rangeTurnover(candles,0,180_000)).toBe(3000.5);
  expect(rangeTurnover(candles,540_000,0)).toBe(8000.5);
  expect(rangeTurnover(candles,180_000,180_000)).toBe(2000.3);
  expect(rangeTurnover(candles,360_000,360_000)).toBeNull();
  expect(rangeTurnover(candles,720_000,720_000)).toBe(0);
});

it('does not present the entire chart turnover for invalid time coordinates',()=>{
  expect(rangeTurnover([{openAt:0,turnover:'100'}],NaN,NaN)).toBeNull();
});

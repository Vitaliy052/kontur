import {z} from 'zod';
import {decimalText} from './market.ts';
import type {Exchange} from './market.ts';

export const btcGuardConfigSchema=z.strictObject({
  enabled:z.boolean(),
  percent:decimalText.refine(value=>Number(value)>=0.01&&Number(value)<=100,'BTC: порог от 0.01 до 100%'),
  windowSec:z.number().int().min(10).max(3600),
  pauseSec:z.number().int().min(1).max(86400),
});
export type BtcGuardConfig=z.infer<typeof btcGuardConfigSchema>;
export {defaultBtcGuard} from './btc-guard-defaults.ts';
export type BtcGuardStatus={config:BtcGuardConfig;exchanges:Record<Exchange,{
  state:'disabled'|'warming'|'ready'|'paused'|'unavailable';
  changePercent:number|null;pausedUntil:number|null;suppressed:number;updatedAt:number|null;
}>};

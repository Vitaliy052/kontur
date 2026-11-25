import {z} from 'zod';
import {intervalMs} from './time.ts';
import type {RuleId} from './settings.ts';
export {bucket,intervalMs} from './time.ts';

export const decimalText = z.string().regex(/^\d{1,32}(\.\d{1,24})?$/);
export const exchangeSchema = z.enum(['binance','bybit']);
export type Exchange = z.infer<typeof exchangeSchema>;
export const symbolSchema = z.string().regex(/^[A-Z0-9]{2,40}$/);
export const instrumentSchema = z.string().regex(/^(binance|bybit):usdt-perp:[A-Z0-9]{2,40}$/);
export const timeSchema = z.number().int().nonnegative().max(8_640_000_000_000_000);
export const qualitySchema = z.enum(['complete','partial','corrected']);
export const barSchema = z.object({
  openAt: timeSchema.refine(t => t % intervalMs === 0),
  open: decimalText, high: decimalText, low: decimalText, close: decimalText,
  turnover: decimalText, final: z.boolean(), revision: z.number().int().nonnegative(),
  quality: qualitySchema,
});
export type Bar = z.infer<typeof barSchema>;
export const tradeSchema = z.object({
  kind: z.literal('trade'), instrumentId: instrumentSchema, eventAt: timeSchema, receivedAt: timeSchema,
  tradeId: z.string().min(1).max(80), source: z.enum(['aggTrade','publicTrade']),
  quality: z.literal('complete'), price: decimalText, qtyBase: decimalText,
  quoteTurnover: z.string().regex(/^\d{1,64}(\.\d{1,48})?$/),
});
export type Trade = z.infer<typeof tradeSchema>;
export type Instrument = {
  id:string; exchange:Exchange; symbol:string; base:string; tickSize:string; qtyStep:string;
  price:string | null; turnover24h:string | null; updatedAt:number;
};
export const instrumentId = (exchange:Exchange,symbol:string) => exchange+':usdt-perp:'+symbol;
export type SourceState = {
  state:'connecting'|'subscribing'|'warming'|'live'|'recovering'|'off'; at:number; active:number; selected:number; ready:number;
  reason?:string; readyByRule?:Partial<Record<RuleId,number>>; lagMs?:number;
};

import {exchanges} from './exchanges.ts';
import type {Exchange} from './exchanges.ts';
export type {Exchange} from './exchanges.ts';
import {z} from 'zod';
import {frameMs} from './time.ts';
import type {ChartFrame} from './time.ts';
import type {RuleId} from './settings.ts';
import {symbolCharacter} from './symbols.ts';
export {bucket,intervalMs} from './time.ts';

export const decimalText = z.string().regex(/^\d{1,32}(\.\d{1,24})?$/);
export const signedDecimalText = z.string().regex(/^-?\d{1,32}(\.\d{1,24})?$/);
export const exchangeSchema = z.enum(exchanges);
const symbolPattern=symbolCharacter+'{2,40}';
export const symbolSchema=z.string().regex(new RegExp(`^${symbolPattern}$`,'u'));
export const symbolQuerySchema=z.string().regex(new RegExp(`^${symbolCharacter}{0,40}$`,'u'));
export const instrumentSchema=z.string().regex(new RegExp(`^(${exchanges.join('|')}):usdt-perp:${symbolPattern}$`,'u'));
export const timeSchema = z.number().int().nonnegative().max(8_640_000_000_000_000);
export const qualitySchema = z.enum(['complete','partial','corrected']);
const baseBarSchema = z.object({
  openAt: timeSchema,
  open: decimalText, high: decimalText, low: decimalText, close: decimalText,
  turnover: decimalText, final: z.boolean(), revision: z.number().int().nonnegative(),
  quality: qualitySchema,
  lastTradeAt: timeSchema.optional(),
});
export const chartBarSchema=(frame:ChartFrame)=>baseBarSchema.extend({openAt:timeSchema.refine(t=>t%frameMs(frame)===0)});
export const barSchema=chartBarSchema('3m');
export type Bar = z.infer<typeof barSchema>;
export const tradeSchema = z.object({
  kind: z.literal('trade'), instrumentId: instrumentSchema, eventAt: timeSchema, receivedAt: timeSchema,
  buyerMaker:z.boolean().optional(),
  tradeId: z.string().min(1).max(80), source: z.enum(['aggTrade','publicTrade']),
  quality: z.literal('complete'), price: decimalText, qtyBase: decimalText,
  quoteTurnover: z.string().regex(/^\d{1,64}(\.\d{1,48})?$/),
});
export type Trade = z.infer<typeof tradeSchema>;
export type Instrument = {
  id:string; exchange:Exchange; symbol:string; base:string; tickSize:string; qtyStep:string;
  price:string | null; turnover24h:string | null; priceChange24h?:number|null; updatedAt:number;
  trades24h?:number|null; volatility24h?:number|null;
};
export type WatchlistRow=Pick<Instrument,'id'|'exchange'|'symbol'|'turnover24h'>&{
  natrAsOf?:number;
  priceChange24h:number|null;trades24h:number|null;volatility24h:number|null;natr5m:number|null;
};
export function dailyPriceRange(high?:string,low?:string) {
  if(high===undefined||low===undefined||+low<=0||+high<+low) return null;
  return (+high / +low - 1)*100;
}
export type InstrumentQuote={id:string}&({status:'trading';turnover24h:string|null;priceChange24h:number|null}|{status:'inactive'|'unknown'});
export type FundingQuote = {rate:number;nextAt:number};
export type InstrumentMetrics = {turnover24h:string|null;priceChange24h:number|null;natr5m:number|null;
  correlationBtc:number|null;funding:FundingQuote|null};
export const instrumentId = (exchange:Exchange,symbol:string) => exchange+':usdt-perp:'+symbol;
export type SourceState = {
  state:'connecting'|'subscribing'|'warming'|'live'|'recovering'|'off'; at:number; active:number; selected:number; ready:number;
  reason?:string; readyByRule?:Partial<Record<RuleId,number>>; lagMs?:number; unavailableIds?:string[];
};

import {densitySchema} from './density.ts';
import {z} from 'zod';
import {decimalText, exchangeSchema, instrumentSchema, symbolSchema} from './market.ts';
import {chartWindowDepth} from './profile.ts';
import {btcGuardConfigSchema} from './btc-guard.ts';

const seconds = z.number().int().min(1).max(86400);
const cooldown = z.number().int().min(0).max(86400);
const toggle = z.object({enabled:z.boolean(), cooldownSec:cooldown});
const priceRule = toggle.extend({windowSec:seconds, referenceAgeSec:seconds, percent:decimalText});
export const ruleSchema = z.enum(['volume','price_fast','price_slow','drop_fast','drop_slow','oi','liq','pump']);
export type RuleId = z.infer<typeof ruleSchema>;
const marketFiltersSchema=z.strictObject({
  turnover24h:decimalText,priceCap:decimalText.nullable(),
  exceptions:z.array(symbolSchema).max(500).refine(a=>new Set(a).size===a.length),
});
export type MarketFilters=z.infer<typeof marketFiltersSchema>;

export const settingsSchema = z.strictObject({
  density:densitySchema.optional(),
  btcGuard:btcGuardConfigSchema.optional(),
  exchanges:z.array(exchangeSchema).max(2).refine(a => new Set(a).size===a.length),
  ...marketFiltersSchema.shape,
  marketFilters:z.strictObject({binance:marketFiltersSchema,bybit:marketFiltersSchema}).partial().optional(),
  chartDepth:z.number().int().min(20).max(500),
  screenerChartDepth:z.number().int().min(chartWindowDepth.min).max(chartWindowDepth.max).optional(),
  watchlistChartDepth:z.number().int().min(chartWindowDepth.min).max(chartWindowDepth.max).optional(),
  volume:toggle.extend({bars:z.number().int().min(1).max(499), minimum:decimalText, multiplier:decimalText, method:z.enum(['median','mean'])}),
  price_fast:priceRule, price_slow:priceRule, drop_fast:priceRule, drop_slow:priceRule,
  oi:toggle.extend({windowSec:seconds, referenceAgeSec:seconds, maxAgeSec:seconds, basisSec:seconds, percent:decimalText, minimum:decimalText, multiplier:decimalText})
    .refine(x => +x.multiplier===0 || x.basisSec >= x.windowSec*3, 'Фон OI должен содержать несколько полных окон'),
  liq:toggle.extend({windowSec:seconds, minimum:decimalText, oiPercent:decimalText, rangeSec:seconds, rangePercent:decimalText}),
  pump:toggle.extend({windowSec:z.number().int().min(180).max(10800), percent:decimalText, volumeMultiplier:decimalText,
    oiPercent:decimalText, minimum:decimalText, trackingSec:seconds, retracePercent:decimalText})
    .refine(x => +x.retracePercent>0 && +x.retracePercent<=100,'Откат от 0 до 100%'),
});
export type Settings = z.infer<typeof settingsSchema>;
export type SettingsVersion = {version:number; effectiveAt:number; value:Settings};
export {profile} from './profile.ts';

export const workspaceSchema = z.strictObject({
  size:z.union([z.literal(4),z.literal(9)]),
  pins:z.array(instrumentSchema).max(100).refine(a => new Set(a).size===a.length),
  exchanges:z.array(exchangeSchema).max(2).refine(a => new Set(a).size===a.length),
  marketExchanges:z.array(exchangeSchema).min(1).max(2).refine(a => new Set(a).size===a.length).optional(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

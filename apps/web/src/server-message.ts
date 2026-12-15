import {z} from 'zod';
import {barSchema,decimalText,exchangeSchema,instrumentSchema,timeSchema,tradeSchema} from '../../../packages/contracts/src/market.ts';
import {ruleSchema} from '../../../packages/contracts/src/settings.ts';
import type {ServerMessage} from '../../../packages/contracts/src/wire.ts';

const count=z.int().nonnegative();
const id=z.string().min(1);
const signal=z.object({
  id,seq:count,instrumentId:instrumentSchema,ruleId:ruleSchema,episodeKey:z.string(),
  marketAt:timeSchema,receivedAt:timeSchema,createdAt:timeSchema,settingsVersion:count,
  previousAt:timeSchema.nullable(),count24h:count,
  evidence:z.record(z.string(),z.union([z.string(),z.number(),z.boolean(),z.null()])),
});
const priceEvent=z.object({
  id,seq:count,alertId:id,instrumentId:instrumentSchema,level:decimalText,price:decimalText,
  direction:z.enum(['up','down']),marketAt:timeSchema,createdAt:timeSchema,
});
const status=z.object({
  state:z.enum(['connecting','subscribing','warming','live','recovering','off']),
  at:timeSchema,active:count,selected:count,ready:count,reason:z.string().optional(),
  readyByRule:z.partialRecord(ruleSchema,count).optional(),lagMs:z.number().optional(),
  unavailableIds:z.array(instrumentSchema).optional(),
});
const oi=z.object({time:timeSchema,base:decimalText,mark:decimalText.nullable(),markAt:timeSchema.nullable()});
// Traded amounts multiply price by quantity and can have more decimal places than prices.
const amount=tradeSchema.shape.quoteTurnover;
const bar=barSchema.extend({turnover:amount});
const liq=z.object({time:timeSchema,long:amount,short:amount});
const chart=z.object({
  instrumentId:instrumentSchema,bars:z.array(bar),signals:z.array(signal),status:z.string(),
  oi:z.array(oi.extend({span:z.object({firstAt:timeSchema,open:decimalText,low:decimalText,high:decimalText}).optional()})),
  liq:z.array(liq),tickSize:decimalText.optional(),
  gaps:z.array(z.object({startAt:timeSchema,endAt:timeSchema,reason:z.string()})).optional(),
  history:z.object({nextBefore:timeSchema.nullable(),unavailable:z.boolean().optional(),asOf:timeSchema.optional()}).optional(),
});
const target={instrumentId:instrumentSchema,generation:count};
const schema=z.discriminatedUnion('type',[
  z.object({type:z.literal('feed.ready'),cursor:count}),
  z.object({type:z.literal('resync.required')}),
  z.object({type:z.literal('price-alert.created'),event:priceEvent}),
  z.object({type:z.literal('price-alert.changed'),alertId:id.optional()}),
  z.object({type:z.literal('signal.created'),signal}),
  z.object({type:z.literal('source.status'),exchange:exchangeSchema,status}),
  z.object({type:z.literal('pump.updated'),id}),
  z.object({type:z.literal('chart.snapshot'),generation:count,chart}),
  z.object({type:z.literal('chart.invalidate'),...target}),
  z.object({type:z.literal('chart.patch'),...target,bar}),
  z.object({type:z.literal('chart.panels'),...target,oi:oi.optional(),liq:liq.optional()}).refine(value=>value.oi||value.liq),
]);

export function parseServerMessage(raw:unknown):ServerMessage|undefined {
  if(typeof raw!=='string')return;
  try{return schema.safeParse(JSON.parse(raw)).data;}catch{return;}
}

import {Decimal} from '../../market/decimal.ts';
import {z} from 'zod';
import {decimalText,instrumentId,signedDecimalText,symbolSchema,timeSchema} from '../../../../../packages/contracts/src/market.ts';
import type {FundingQuote} from '../../../../../packages/contracts/src/market.ts';
import type {OiPoint} from '../../../../../packages/contracts/src/wire.ts';
import type {MarketObservation} from '../adapter.ts';

const markSchema=z.object({e:z.literal('markPriceUpdate'),E:timeSchema,s:symbolSchema,p:decimalText,st:z.literal(1).optional()});
const premiumIndex=z.object({symbol:symbolSchema,lastFundingRate:signedDecimalText.transform(Number),nextFundingTime:timeSchema});
export function binanceFunding(rows:unknown[]):Map<string,FundingQuote> {
  return new Map(rows.flatMap(raw=>{
    const row=premiumIndex.safeParse(raw);
    return row.success&&row.data.nextFundingTime>0?[[row.data.symbol,{rate:row.data.lastFundingRate,nextAt:row.data.nextFundingTime}]]:[];
  }));
}
const liquidationSchema=z.object({e:z.literal('forceOrder'),st:z.literal(1).optional(),
  o:z.object({s:symbolSchema,S:z.enum(['SELL','BUY']),ap:decimalText,z:decimalText,T:timeSchema})});
export function binanceMark(data:unknown,receivedAt:number):MarketObservation|null {
  const p=markSchema.safeParse(data);
  if(!p.success||!Number(p.data.p)) return null;
  const {s,E,p:price}=p.data;
  return {kind:'mark',instrumentId:instrumentId('binance',s),eventAt:E,receivedAt,price};
}
export function binanceLiquidation(data:unknown,receivedAt:number):MarketObservation|null {
  const p=liquidationSchema.safeParse(data);
  if(!p.success) return null;
  const {s,S,ap,z,T}=p.data.o;
  const total=new Decimal(z).times(ap);
  if(total.lte(0)) return null;
  const value=total.toFixed();
  return {kind:'liquidation',instrumentId:instrumentId('binance',s),eventAt:T,receivedAt,priceBasis:'execution',referencePrice:ap,qtyBase:z,
    point:{time:T,long:S==='SELL'?value:'0',short:S==='BUY'?value:'0'}};
}
const oiSchema=z.object({symbol:symbolSchema,time:timeSchema,openInterest:decimalText});
const historicalOiSchema=z.object({symbol:symbolSchema,timestamp:timeSchema,sumOpenInterest:decimalText});
export function binanceOi(data:unknown,symbol:string,receivedAt:number):MarketObservation|null {
  const p=oiSchema.safeParse(data);
  if(!p.success || p.data.symbol!==symbol) return null;
  return {kind:'oi',instrumentId:instrumentId('binance',symbol),eventAt:p.data.time,receivedAt,
    point:{time:p.data.time,base:p.data.openInterest,mark:null,markAt:null}};
}
export function binanceOiHistory(data:unknown,symbol:string,before:number):OiPoint[] {
  if(!Array.isArray(data)) return [];
  return data.flatMap(row=>{
    const p=historicalOiSchema.safeParse(row);
    if(!p.success||p.data.symbol!==symbol||p.data.timestamp>=before) return [];
    return [{time:p.data.timestamp,base:p.data.sumOpenInterest,mark:null,markAt:null}];
  }).sort((a,b)=>a.time-b.time);
}

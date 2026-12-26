import {z} from 'zod';
import {symbolSchema} from './market.ts';

export const densityMinimum=150000;
export const isDensitySymbol=(symbol:string)=>symbol!=='BTCUSDT'&&symbol!=='ETHUSDT';
const amount=z.number().min(0).max(1e13);
const integer=(min:number,max:number)=>z.number().int().min(min).max(max);
const percent=integer(0,100);
const ranking=z.object({
  makerFilter:z.boolean().default(true),mirror:z.boolean().default(true),ladder:z.boolean().default(true),following:z.boolean().default(true),
  sizeTolerance:percent.default(20),mirrorTolerance:percent.default(15),mirrorMemorySec:integer(0,3600).default(60),
  ladderSize:integer(3,12).default(3),stepTolerance:percent.default(20),
  moveCount:integer(1,20).default(2),moveWindowSec:integer(1,600).default(30),
  replaceSec:integer(1,30).default(2),moveTolerance:percent.default(30),
  minScore:percent.default(60),perCoin:integer(0,50).default(1),
  strengthTarget:z.number().min(1).max(1000).default(3),ratioTarget:z.number().min(1).max(10000).default(40),
  ageTarget:integer(1,86400).default(180),flowTarget:integer(1,86400).default(120),
  holdDistance:z.number().min(.01).max(20).default(.3),holdTarget:integer(1,3600).default(5),
  refillTarget:integer(1,100).default(1),
  strengthWeight:percent.default(20),ratioWeight:percent.default(15),largestWeight:percent.default(10),
  ageWeight:percent.default(20),flowWeight:percent.default(15),holdWeight:percent.default(10),
  refillWeight:percent.default(10),pullPenalty:percent.default(30),
});
export const densitySchema=z.strictObject({
  ...ranking.shape,
  adaptiveDistance:z.boolean().default(true),distanceCap:z.number().min(.01).max(20).default(1.5),
  natrMultiple:z.number().min(.1).max(10).default(1),rangeMultiple:z.number().min(.1).max(10).default(1.25),
  rangeMinutes:integer(1,15).default(5),
  arrival:z.boolean().default(true),arrivalSound:z.boolean().default(true),
  arrivalSec:integer(2,60).default(8),arrivalCooldownSec:integer(0,3600).default(60),
  scope:z.enum(['wide','strict']).default('strict'),minuteTurnover:amount.default(10000),minuteTrades:integer(0,1000000).default(30),
  enabled:z.boolean(),limit:integer(1,250),rotationSec:integer(15,3600),graceMin:integer(0,120),
  depth:z.union([z.literal(100),z.literal(500),z.literal(1000)]).default(500),
  day:amount,quarter:amount,natr:z.number().min(0).max(100),quality:z.boolean(),
  pins:z.array(symbolSchema).max(250).refine(a=>a.every(s=>s.endsWith('USDT'))&&new Set(a).size===a.length)
    .transform(pins=>pins.filter(isDensitySymbol)),
  mode:z.enum(['auto','fixed']),floor:amount.min(densityMinimum),fixed:amount.min(densityMinimum),multiple:z.number().min(1).max(10000),
  neighbors:integer(3,50),flowSec:integer(0,600),flowMinutes:integer(1,15),ageSec:integer(0,3600),
  distance:z.number().min(.01).max(20),mergeTicks:integer(0,10),refillPct:integer(1,100),
  pullPct:z.number().min(.01).max(10),pulls:integer(1,20),penaltyMin:integer(0,120),
  overlays:z.boolean(),lines:integer(1,10),sound:z.boolean(),volume:integer(0,100),
  approach:z.number().min(.01).max(20),cooldownSec:integer(0,3600),
}).refine(c=>c.strengthWeight+c.ratioWeight+c.largestWeight+c.ageWeight+c.flowWeight+c.holdWeight+c.refillWeight>0,
  {path:['strengthWeight'],message:'Укажите хотя бы один положительный вес качества'}).refine(c=>c.pins.length<=c.limit,'Число закреплённых монет превышает лимит');
// Older profiles may store lower automatic and fixed thresholds.
const storedMinimum=amount.transform(n=>Math.max(n,densityMinimum));
export const storedDensitySchema=densitySchema.safeExtend({floor:storedMinimum,fixed:storedMinimum});
export type DensityConfig=z.infer<typeof densitySchema>;
export const densityDefaults:DensityConfig={
  ...ranking.parse({}),
  adaptiveDistance:true,distanceCap:1.5,natrMultiple:1,rangeMultiple:1.25,rangeMinutes:5,
  arrival:true,arrivalSound:true,arrivalSec:8,arrivalCooldownSec:60,
  enabled:true,scope:'wide',minuteTurnover:10000,minuteTrades:30,limit:150,rotationSec:60,graceMin:10,depth:500,day:10000000,quarter:300000,natr:.7,quality:true,pins:[],
  mode:'auto',floor:densityMinimum,fixed:densityMinimum,multiple:8,neighbors:10,flowSec:20,flowMinutes:5,
  ageSec:30,distance:5,mergeTicks:1,refillPct:30,pullPct:.3,pulls:2,penaltyMin:10,
  overlays:true,lines:3,sound:false,volume:50,approach:.3,cooldownSec:60,
};
export type DensityCandidate={
  heldSec:number;moves:number;
  id:string;instrument:string;side:'bid'|'ask';price:number;amount:number;since:number;
  distance:number;ratio:number;threshold:number;flow:number;refills:number;demoted:boolean;count:number;
};
export type ScoreParts=Record<'strength'|'ratio'|'largest'|'age'|'flow'|'hold'|'refill'|'penalty',number>;
export type DensityReach={maxDistance:number;rangePct:number;natr5m:number|null};
export type DensityLevel=DensityCandidate&{score:number;parts:ScoreParts;reach?:DensityReach};
export type HiddenDensity=Pick<DensityLevel,'id'|'instrument'|'price'|'side'|'amount'|'score'|'distance'|'reach'>&{
  memoryLeftSec?:number;
  reason:'mirror'|'mirrorMemory'|'ladder'|'following'|'score'|'limit'|'distance';
};
export type DepthHealth={resubscriptions?:number;open:number;groups:number;reconnects:number;gaps:number;lastIssue?:string;lastIssueAt?:number;
  threadCpuUs:number;bytes:number;messages:number;booksWithRange:number};
export type DensityFeed={
  health?:DepthHealth;
  asOf:number;catalogueStale?:boolean;pending?:number;state:'off'|'local'|'warming'|'live'|'partial'|'reconnecting'|'empty';
  total:number;checked:number;ranked:number;priority:number;selected:string[];ready:string[];shallow:string[];
  missingPins:string[];levels:DensityLevel[];hidden:HiddenDensity[];
};

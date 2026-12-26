import {z} from 'zod';
import {instrumentSchema} from './market.ts';
import type {Bar,Exchange,SourceState} from './market.ts';
import type {RuleId,SettingsVersion,Workspace} from './settings.ts';
import type {PriceAlertEvent} from './price-alerts.ts';

export const signalRetentionMs=48*3600_000;
export type Evidence = Record<string, string|number|boolean|null>;
export type Candidate = {
  instrumentId:string; ruleId:RuleId; episodeKey:string; marketAt:number; receivedAt:number;
  settingsVersion:number; evidence:Evidence;
};
export type Signal = Candidate & {id:string; seq:number; createdAt:number; previousAt:number|null; count24h:number};
export type OiPoint = {time:number; base:string; mark:string|null; markAt:number|null};
export type ChartOiPoint = OiPoint & {span?:{firstAt:number;open:string;low:string;high:string}};
export type LiqPoint = {time:number; long:string; short:string};
export type CoverageGap={startAt:number;endAt:number;reason:string};
export type ChartHistory={nextBefore:number|null;unavailable?:boolean;asOf?:number};
export type ChartMode='sync'|'local'|'mini';
export type ChartLayers=Pick<Chart,'instrumentId'|'signals'|'oi'|'liq'|'gaps'>;
export type Chart = {instrumentId:string; bars:Bar[]; signals:Signal[]; oi:ChartOiPoint[]; liq:LiqPoint[];
  status:string;gaps?:CoverageGap[];tickSize?:string;history?:ChartHistory;deferred?:boolean};
export type Bootstrap = {cursor:number; signals:Signal[]; signalAlternatives?:Signal[]; settings:SettingsVersion;
  workspace:{version:number; value:Workspace}; sources:Partial<Record<Exchange,SourceState>>};
export const clientMessage = z.discriminatedUnion('type',[
  z.object({type:z.literal('feed.subscribe'),afterSeq:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)}),
  z.object({type:z.literal('chart.subscribe'),ids:z.array(instrumentSchema).max(9).refine(a=>new Set(a).size===a.length),generation:z.number().int().nonnegative()}),
]);
export type ServerMessage =
  | {type:'price-alert.created';event:PriceAlertEvent}
  | {type:'price-alert.changed';alertId?:string}
  | {type:'signal.created'; signal:Signal}
  | {type:'feed.ready'; cursor:number}
  | {type:'resync.required'}
  | {type:'chart.snapshot'; chart:Chart; generation:number}
  | {type:'chart.invalidate'; instrumentId:string; generation:number}
  | {type:'chart.patch'; instrumentId:string; bar:Bar; generation:number}
  | {type:'chart.panels'; instrumentId:string; oi?:OiPoint; liq?:LiqPoint; generation:number}
  | {type:'source.status'; exchange:Exchange; status:SourceState}
  | {type:'pump.updated'; id:string};

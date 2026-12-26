export type Side='support'|'resistance';
// Indices are local to one uninterrupted series, times are exchange milliseconds.
export type Pivot={side:Side;i:number;price:number;confirmed:number;at:number;knownAt:number;reaction:number};
export type AnchorRule={maxGapATR:number;minMoveATR:number};
export const contextMinutes=(age:number)=>Math.max(15,Math.round(age*0.36));
export type Profile={version:string;anchor?:AnchorRule;minAge:number;maxAge:number;miss:number;pierce:number;maxPercent:number;
  minScore:number;minTurnoverDay:number;minTurnover15:number;minSeparation:number;wave:number;reaction:number};
export const initial:Profile={version:'first-2',minAge:15,maxAge:360,miss:0.5,pierce:0.35,maxPercent:1,
  minScore:80,minTurnoverDay:10_000_000,minTurnover15:50_000,minSeparation:5,wave:1.5,reaction:0.75};
export const broad:Profile={...initial,version:'wide-2',minAge:10,miss:0.8,pierce:0.8,minScore:0};
export const swing={...initial,version:'swing-1',anchor:{maxGapATR:0.3,minMoveATR:2.5}};
export type Line={a:Pivot;b:Pivot;side:Side;slope:number};
export type Contact={i:number;at:number;confirmed:number;price:number;error:number;reaction:number};
export type Stage='approach'|'formed';
export type Formation=Snapshot&{linePrice:number;price:number;crossing:boolean;turnover24h:number|null;
  turnover15:number;updatedAt:number;restored:boolean};
export const minTrendMove=3;
export const trendDefaults={move:minTrendMove,day:swing.minTurnoverDay,quarter:swing.minTurnover15,surge:true};
export type TrendFilters=typeof trendDefaults;
export type LineFilters={min:number;max:number;distance:number;score:number;contacts:number};
export function passesLineFilters(item:Formation,f:LineFilters){
  return item.age>=f.min&&item.age<=f.max&&item.distance<=f.distance&&
    (item.stage==='approach'||item.contacts.length>=f.contacts&&(item.score??0)>=f.score);
}
export type TrendReading={move:number;turnover24h:number|null;turnover15:number};
export function surgeMatch(item:TrendReading,f:TrendFilters){
  const day=item.turnover24h;
  return f.surge&&day!=null&&day<f.day&&day>=3_000_000&&item.turnover15>=Math.max(500_000,.1*day);
}
export function passesTrendFilters(item:TrendReading,f:TrendFilters){
  return Math.abs(item.move)>=f.move&&item.turnover15>=f.quarter&&((item.turnover24h??0)>=f.day||surgeMatch(item,f));
}
export type TrendStage='early'|'active'|'pullback'|'pause';
// Signed percentages from the same start close to the extreme and latest close.
export type TrendLeg={direction:'up'|'down';stage:TrendStage;startAt:number;extremeAt:number;
  move:number;change:number;age:number;sinceExtreme:number};
// firstSeen is the close time of the qualifying 1m candle. startAt remains the price baseline.
export type Trend=TrendLeg&TrendReading&{id:string;instrument:string;asOf:number;firstSeen:number|null;restored:boolean};
export type FormationList={items:Formation[];trends:Trend[];asOf:number;localOnly:boolean;enabled:boolean;
  coverage:Record<'binance'|'bybit',{total:number;ready:number;stale:number;failed:number;illiquid:number}>};
export type Snapshot={id:string;instrument:string;stage:Stage;line:Line;contacts:Contact[];asOf:number;firstSeen:number;
  score:number|null;points:Record<string,number>;distance:number;age:number;waves:number[];compression:boolean;version:string};

import type {Bar,Exchange,FundingQuote,Instrument,Trade} from '../../../../packages/contracts/src/market.ts';
import type {ChartFrame} from '../../../../packages/contracts/src/time.ts';
import type {OiPoint,LiqPoint} from '../../../../packages/contracts/src/wire.ts';

export type MarketObservation = (Trade |
  {kind:'oi';instrumentId:string;eventAt:number;receivedAt:number;point:OiPoint} |
  {kind:'liquidation';instrumentId:string;eventAt:number;receivedAt:number;point:LiqPoint;priceBasis?:'execution'|'bankruptcy';referencePrice?:string;qtyBase?:string} |
  {kind:'mark';instrumentId:string;eventAt:number;receivedAt:number;price:string}) & {receivedMono?:number};
export type Stream = {ready:Promise<void>; done:Promise<string>; close():void; setPaused?(paused:boolean):void};
export type OiPeriod='5m'|'15m'|'1h'|'4h';
export interface Adapter {
  readonly exchange:Exchange;
  readonly grouping?:{size:number;rotationMs:number};
  pairedStats?():Record<string,number>;
  loadUniverse(signal:AbortSignal,onDiscard?:(count:number,total:number)=>void):Promise<Instrument[]>;
  loadFunding(signal:AbortSignal):Promise<Map<string,FundingQuote>>;
  loadHistory(symbol:string,before:number,limit:number,signal:AbortSignal):Promise<Bar[]>;
  loadChartBars?(symbol:string,before:number,limit:number,signal:AbortSignal,frame:ChartFrame,request?:import('./rest.ts').ChartRequest):Promise<Bar[]>;
  loadOiHistory?(symbol:string,before:number,limit:number,signal:AbortSignal,period?:OiPeriod):Promise<OiPoint[]>;
  pollOi?(symbols:()=>string[],onEvent:(event:MarketObservation)=>void,signal:AbortSignal):Promise<void>;
  subscribe(symbols:string[],onEvent:(event:MarketObservation)=>void, signal:AbortSignal, scoped?:boolean,onBadFrame?:()=>void):Stream;
}

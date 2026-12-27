import type {Bar} from './market.ts';
import {frameMs,type ChartFrame} from './time.ts';

// The scanner and ordinary chart endpoints accept ChartFrame only.
export const secondFrames=['1s','5s','10s','15s','30s'] as const;
export type SecondFrame=typeof secondFrames[number];
export type PlaybookFrame=SecondFrame|ChartFrame;
export const isSeconds=(frame:PlaybookFrame):frame is SecondFrame=>frame.endsWith('s');
export const playbookStep=(frame:PlaybookFrame)=>isSeconds(frame)?Number.parseInt(frame)*1000:frameMs(frame);
export const utcDay=(ms:number)=>Math.floor(ms/86400000)*86400000;
export const recentWindow=240_000;
export const recentBinance=(id:string,from:number,now=Date.now())=>
  id.startsWith('binance:')&&from>=now-48*3600_000+60_000;
export type SecondPage={instrumentId:string;bars:Bar[];tickSize?:string;aggregated?:boolean};

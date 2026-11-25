import type {PriceFormatBuiltIn,UTCTimestamp} from 'lightweight-charts';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Chart,LiqPoint,OiPoint} from '../../../../../packages/contracts/src/wire.ts';
import {bucket} from '../../../../../packages/contracts/src/time.ts';
import {api} from '../../api.ts';

export function fetchChartArchive(id:string,before?:number,signal?:AbortSignal) {
  const params=new URLSearchParams({instrumentId:id,archive:'1',limit:'500'});
  if(before!==undefined) params.set('before',String(before));
  return api<Chart>('chart?'+params,{signal});
}

export function mergeChartBars(older:Bar[]=[],current:Bar[]=[]) {
  const merged=new Map(older.map(bar=>[bar.openAt,bar]));
  for(const bar of current) {
    const authoritative=merged.get(bar.openAt);
    if(bar.quality!=='partial'||!authoritative?.final||authoritative.quality==='partial') merged.set(bar.openAt,bar);
  }
  return [...merged.values()].sort((a,b)=>a.openAt-b.openAt);
}

const decimals=(value:string)=>value.split('.')[1]?.replace(/0+$/,'').length??0;

export function chartPriceFormat(bars:Bar[],tickSize?:string):PriceFormatBuiltIn {
  const step=tickSize&&Number(tickSize)>0?Number(tickSize):undefined;
  const tickDecimals=step?decimals(tickSize!):0;
  let precision=step?tickDecimals:bars.length?0:2;
  for(const bar of bars) {
    precision=Math.max(precision,decimals(bar.open),decimals(bar.high),decimals(bar.low),decimals(bar.close));
  }
  return {type:'price',precision,minMove:step&&precision===tickDecimals?step:Number('1e-'+precision)};
}

const seconds=(ms:number)=>Math.floor(ms/1000) as UTCTimestamp;
export function chartPanels(bars:Bar[],oi:OiPoint[],liq:LiqPoint[]) {
  const lastOi=new Map<number,OiPoint>();
  for(const point of oi) {
    const at=bucket(point.time);
    if((lastOi.get(at)?.time??-1)<=point.time) lastOi.set(at,point);
  }
  const amounts=new Map<number,{long:number;short:number}>();
  for(const point of liq) {
    const at=bucket(point.time);
    const previous=amounts.get(at);
    amounts.set(at,{long:(previous?.long??0)+Number(point.long),short:(previous?.short??0)+Number(point.short)});
  }
  return {
    oi:bars.map(({openAt})=>{
      const point=lastOi.get(openAt);
      const time=seconds(openAt);
      return point?{time,value:Number(point.base)}:{time};
    }),
    long:bars.map(({openAt})=>{
      const point=amounts.get(openAt);
      const time=seconds(openAt);
      return point?{time,value:point.long}:{time};
    }),
    short:bars.map(({openAt})=>{
      const point=amounts.get(openAt);
      const time=seconds(openAt);
      return point?{time,value:-point.short}:{time};
    }),
  };
}

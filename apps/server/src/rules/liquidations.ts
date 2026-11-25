import {Decimal} from '../market/decimal.ts';
import {freshOi} from './oi.ts';
import {percentChange} from './price.ts';
import type {LiqPoint,OiPoint} from '../../../../packages/contracts/src/wire.ts';
import type {Settings} from '../../../../packages/contracts/src/settings.ts';

export function liquidationResult(rows:LiqPoint[],oi:OiPoint|null,range:{low:string;high:string}|null,at:number,
    observedAt:number,config:Settings['liq'],oiMaxAgeSec=90) {
  const minimum=new Decimal(config.minimum);
  const fraction=new Decimal(config.oiPercent);
  const rangeThreshold=new Decimal(config.rangePercent);
  const since=at-config.windowSec*1000;
  if(!config.enabled||observedAt>since||(minimum.isZero()&&fraction.isZero())) return undefined;

  let long=new Decimal(0),short=new Decimal(0);
  for(const row of rows) {
    if(row.time<=since||row.time>at) continue;
    long=long.plus(row.long);
    short=short.plus(row.short);
  }
  const total=long.plus(short);
  const marketRange=range?percentChange(range.high,range.low):null;
  const oiNotional=freshOi(oi,at,oiMaxAgeSec*1000)?new Decimal(oi.base).times(oi.mark):null;
  const pct=oiNotional?.gt(0)?total.times(100).div(oiNotional):null;
  if((fraction.gt(0)&&pct===null)||(rangeThreshold.gt(0)&&marketRange===null)) return undefined;
  if(total.lt(minimum)||(pct?.lt(fraction)??false)||(marketRange?.lt(rangeThreshold)??false)) return null;
  return {total:total.toFixed(),long:long.toFixed(),short:short.toFixed(),oiPercent:pct?.toFixed()??null,
    oiNotional:oiNotional?.toFixed()??null,rangePercent:marketRange?.toFixed()??null,windowMs:config.windowSec*1000};
}
export function liquidationEvidence(...args:Parameters<typeof liquidationResult>) {return liquidationResult(...args)??null;}

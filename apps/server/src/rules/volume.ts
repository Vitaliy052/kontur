import {Decimal} from '../market/decimal.ts';
import {intervalMs} from '../../../../packages/contracts/src/market.ts';
import type {Bar} from '../../../../packages/contracts/src/market.ts';
import type {Settings} from '../../../../packages/contracts/src/settings.ts';

export function median(values:Decimal[]) {
  const sorted=[...values].sort((a,b)=>a.cmp(b));
  const i=Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[i] : sorted[i-1].plus(sorted[i]).div(2);
}
export function volumeBaseline(openAt:number, history:Bar[], config:Settings['volume']):Decimal|null {
  if(!config.enabled || history.length<config.bars) return null;
  const bars=history.slice(-config.bars);
  const contiguous=bars.every((bar,i)=>bar.final && bar.quality!=='partial' && bar.openAt===openAt-(bars.length-i)*intervalMs);
  if(!contiguous) return null;
  const values=bars.map(bar=>new Decimal(bar.turnover));
  const base=config.method==='median'?median(values):Decimal.sum(...values).div(values.length);
  return base.gt(0)?base:null;
}
export function volumeEvidence(current:Bar,base:Decimal|null,config:Settings['volume']) {
  if(current.quality==='partial' || !base || !config.enabled) return null;
  const value=new Decimal(current.turnover);
  if(value.lt(config.minimum) || value.lt(base.times(config.multiplier))) return null;
  return {base:base.toFixed(),turnover:value.toFixed(),multiple:value.div(base).toFixed(4).replace(/\.?0+$/,''),
    barAt:current.openAt, unit:'USDT', intervalMs, bars:config.bars,method:config.method,minimum:config.minimum,multiplier:config.multiplier};
}
export const evaluateVolume=(current:Bar,history:Bar[],config:Settings['volume']) =>
  volumeEvidence(current,volumeBaseline(current.openAt,history,config),config);

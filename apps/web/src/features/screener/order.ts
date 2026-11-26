import type {RuleId} from '../../../../../packages/contracts/src/settings.ts';
import type {Signal} from '../../../../../packages/contracts/src/wire.ts';

export function visibleSignals(signals:Signal[],hidden:ReadonlySet<RuleId>) {
  const result=new Map<string,Signal>();
  for(const signal of signals) {
    if(!hidden.has(signal.ruleId)&&!result.has(signal.instrumentId)) result.set(signal.instrumentId,signal);
  }
  return result;
}

export function visibleOrder(pins:string[], ranked:string[],exchange:string,size:number,frozen:string[]|null) {
  const source=frozen??[...pins,...ranked];
  const filtered=source.filter(id=>exchange==='all'||id.startsWith(exchange+':'));
  return [...new Set(filtered)].slice(0,size);
}

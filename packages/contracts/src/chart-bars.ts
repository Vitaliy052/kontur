import type {Bar} from './market.ts';

// Completeness and closure outrank revision: REST revision zero can repair a
// partial stream candle. Revisions compare observations of the same quality.
export function preferChartBar(cached:Bar|undefined,incoming:Bar):Bar {
  if(!cached) return incoming;
  const rank=(bar:Bar)=>(bar.quality==='partial'?0:2)+(bar.final?1:0);
  if(rank(cached)!==rank(incoming)) return rank(incoming)>rank(cached)?incoming:cached;
  if(incoming.revision!==cached.revision) return incoming.revision>cached.revision?incoming:cached;
  if((incoming.lastTradeAt??0)<(cached.lastTradeAt??0)) return cached;
  return incoming;
}

import {useSyncExternalStore} from 'react';
import {z} from 'zod';
import {minTrendMove,passesTrendFilters,swing,trendDefaults,type Formation,type Trend} from '../../../../../packages/contracts/src/formations.ts';
import {storage} from '../../storage.ts';

const schema=z.object({
  venue:z.enum(['all','binance','bybit']),side:z.enum(['all','support','resistance']),
  direction:z.enum(['all','up','down']).default('all'),
  move:z.number().min(minTrendMove).default(minTrendMove),
  surge:z.boolean().default(trendDefaults.surge),
  day:z.number().nonnegative(),quarter:z.number().nonnegative(),
  min:z.number().int().min(swing.minAge).max(swing.maxAge),max:z.number().int().min(swing.minAge).max(swing.maxAge),
  distance:z.number().min(.01).max(3),contacts:z.number().int().min(3).max(72),score:z.number().int().min(0).max(100),
}).refine(v=>v.min<=v.max);
export type Filters=z.infer<typeof schema>;
export const defaults:Filters={venue:'all',side:'all',direction:'all',...trendDefaults,
  min:swing.minAge,max:swing.maxAge,distance:swing.maxPercent,contacts:3,score:swing.minScore};
const key='kontur.formations.v1';
function read(){
  try{return schema.parse(JSON.parse(storage.getItem(key)??'null'));}catch{return defaults;}
}
let current=read();
const listeners=new Set<()=>void>();
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};}
export function useFilters(){return useSyncExternalStore(subscribe,()=>current);}
export function saveFilters(value:Filters){
  current=schema.parse(value);
  storage.setItem(key,JSON.stringify(current));
  listeners.forEach(fn=>fn());
  return storage.getItem(key)===JSON.stringify(current);
}
function venueMatches(item:Formation|Trend,f:Filters){
  return f.venue==='all'||item.instrument.startsWith(f.venue+':');
}
export function matchesTrend(item:Trend,f:Filters){
  return venueMatches(item,f)&&passesTrendFilters(item,f)&&(f.direction==='all'||f.direction===item.direction);
}
export function matches(item:Formation,f:Filters){
  return venueMatches(item,f)&&item.turnover15>=f.quarter&&(item.turnover24h??0)>=f.day&&(f.side==='all'||item.line.side===f.side)
    &&item.age>=f.min&&item.age<=f.max&&item.distance<=f.distance
    &&(item.stage==='approach'||item.contacts.length>=f.contacts&&(item.score??0)>=f.score);
}

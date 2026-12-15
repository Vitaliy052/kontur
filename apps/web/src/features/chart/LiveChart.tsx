import {useSyncExternalStore} from 'react';
import type {ReactNode} from 'react';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import type {ChartCache} from './chart-cache.ts';

export function LiveChart({cache,id,children}:{
  cache:ChartCache;id:string;children:(chart:Chart|undefined)=>ReactNode;
}){
  const chart=useSyncExternalStore(cache.subscribe,()=>cache.get(id));
  return children(chart);
}

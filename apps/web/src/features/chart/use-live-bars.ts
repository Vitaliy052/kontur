import {useMemo,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {projectLiveBars} from './chart-data.ts';

export function useLiveBars(bars:Bar[],quote:Bar|undefined,frame:ChartFrame,asOf?:number) {
  const [previous,setPrevious]=useState<{frame:ChartFrame;quote:Bar|undefined;asOf?:number;bar?:Bar}>();
  const prior=previous?.frame===frame&&previous.asOf===asOf?previous.bar:undefined;
  const projected=useMemo(()=>projectLiveBars(bars,quote,frame,prior,asOf),[bars,quote,frame,prior,asOf]);
  if(previous?.frame!==frame||previous?.quote!==quote||previous?.asOf!==asOf) {
    // Retain the open and extrema seen between native snapshots.
    setPrevious({frame,quote,asOf,bar:quote&&projected!==bars?projected.at(-1):undefined});
  }
  return projected;
}

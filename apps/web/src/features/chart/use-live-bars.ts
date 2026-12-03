import {useMemo,useState} from 'react';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {projectLiveBars} from './chart-data.ts';
import type {LiveQuote} from './chart-data.ts';

export function useLiveBars(bars:Bar[],quote:LiveQuote|undefined,frame:ChartFrame) {
  const [previous,setPrevious]=useState<{frame:ChartFrame;quote:LiveQuote|undefined;bar?:Bar}>();
  const prior=previous?.frame===frame?previous.bar:undefined;
  const projected=useMemo(()=>projectLiveBars(bars,quote,frame,prior),[bars,quote,frame,prior]);
  if(previous?.frame!==frame||previous?.quote!==quote) {
    // Retain the open and extrema seen between native snapshots.
    setPrevious({frame,quote,bar:quote&&projected!==bars?projected.at(-1):undefined});
  }
  return projected;
}

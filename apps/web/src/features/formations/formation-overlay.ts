import {createContext,useContext,useMemo} from 'react';
import {contextMinutes,type Formation,type Trend} from '../../../../../packages/contracts/src/formations.ts';
import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import {mergeChartBars} from '../chart/chart-data.ts';
import {bucket} from '../../../../../packages/contracts/src/time.ts';

export type FormationView={item:Formation|Trend;bars:Bar[]};
export const FormationContext=createContext<FormationView|undefined>(undefined);
export const formationFrame=(item:Formation|Trend)=>'line' in item?'1m':'3m';
export const formationDepth=(item:Formation|Trend)=>Math.ceil((item.age+contextMinutes(item.age))/('line' in item?1:3))+2;

// Keep the rolling 1m cache intact. Skip an incomplete left edge and show
// the current 3m candle only when its opening minute is available.
export function trendBars(minutes:readonly Bar[]){
  const bars:Bar[]=[];
  for(let i=0;i<minutes.length;i++){
    const first=minutes[i];
    if(first.openAt!==bucket(first.openAt))continue;
    const group=minutes.slice(i,i+3),last=group.at(-1)!;
    if(group.some((b,j)=>b.openAt!==first.openAt+j*60000||b.quality==='partial'))continue;
    if(group.length<3&&last.final)continue;
    bars.push({...last,openAt:first.openAt,open:first.open,
      high:group.reduce((v,b)=>+b.high>+v?b.high:v,first.high),
      low:group.reduce((v,b)=>+b.low<+v?b.low:v,first.low),
      turnover:String(group.reduce((sum,b)=>sum+Number(b.turnover),0)),
      quality:group.some(b=>b.quality==='corrected')?'corrected':'complete',
      final:group.length===3&&group.every(b=>b.final)});
  }
  return bars;
}
export function useFormationView(id:string,frame:string,current:Bar[]){
  const view=useContext(FormationContext);
  const item=view?.item.instrument===id?view.item:undefined;
  const seed=item&&frame===formationFrame(item)?view?.bars:undefined;
  const bars=useMemo(()=>{
    if(!seed)return current;
    // The trade counter of the open minute is unrelated to chart snapshot revisions.
    const tail=seed.at(-1),hasLive=tail&&!tail.final&&current.some(b=>b.openAt===tail.openAt);
    return mergeChartBars(hasLive?seed.slice(0,-1):seed,current);
  },[seed,current]);
  return {item,bars,depth:item&&seed?formationDepth(item):undefined};
}

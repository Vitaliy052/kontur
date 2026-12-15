import type {Chart} from '../../../../../packages/contracts/src/wire.ts';

// One grid of inactive charts for quick returns, plus up to nine live subscriptions.
export function retainCharts(charts:Record<string,Chart>,active:readonly string[]) {
  const inactive=Object.keys(charts).filter(id=>!active.includes(id));
  const keys=[...inactive.slice(-9),...active.filter(id=>charts[id])];
  return Object.fromEntries(keys.map(id=>[id,charts[id]]));
}

// One cache per authenticated dashboard. Unchanged chart references let React
// skip every subscriber except the views of the updated instrument.
export function createChartCache(){
  let charts:Record<string,Chart>={};
  const listeners=new Set<()=>void>();
  const notify=()=>listeners.forEach(listener=>listener());
  return {
    subscribe(listener:()=>void){
      listeners.add(listener);
      return ()=>{listeners.delete(listener);};
    },
    get:(id:string):Chart|undefined=>charts[id],
    set(chart:Chart){
      charts[chart.instrumentId]=chart;
      notify();
    },
    retain(active:readonly string[]){
      charts=retainCharts(charts,active);
      notify();
    },
  };
}
export type ChartCache=ReturnType<typeof createChartCache>;

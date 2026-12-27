import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Chart,ServerMessage} from '../../../../../packages/contracts/src/wire.ts';
import type {ChartCache} from './chart-cache.ts';
import {mergeChartOi} from './chart-data.ts';

function mergeBars(existing:Bar[],incoming:Bar[]) {
  const map=new Map(existing.map(bar=>[bar.openAt,bar]));
  for(const bar of incoming) {
    const old=map.get(bar.openAt);
    if(!old||bar.revision>old.revision||(bar.revision===old.revision&&bar.final&&!old.final)) map.set(bar.openAt,bar);
  }
  return [...map.values()].sort((a,b)=>a.openAt-b.openAt).slice(-1000);
}
const mergePoints=<T extends {time:number}>(a:T[],b:T[])=>[...new Map([...a,...b].map(x=>[x.time,x])).values()]
  .sort((x,y)=>x.time-y.time).slice(-20_000);
const blankChart=(id:string):Chart=>({instrumentId:id,bars:[],signals:[],oi:[],liq:[],status:'Наблюдение'});

type ChartMessage=Extract<ServerMessage,{generation:number}>;

export function createChartSubscription(charts:ChartCache){
  let generation=0,active:string[]=[];
  let refresh:ReturnType<typeof setTimeout>|undefined;
  const deltas=new Map<string,Chart>();
  function reset(){
    clearTimeout(refresh);
    deltas.clear();
    active=[];
  }
  function subscribe(ws:WebSocket,ids:string[]){
    reset();
    active=ids;
    charts.retain(ids);
    ws.send(JSON.stringify({type:'chart.subscribe',ids,generation:++generation}));
  }
  function receive(ws:WebSocket,message:ChartMessage){
    const id=message.type==='chart.snapshot'?message.chart.instrumentId:message.instrumentId;
    if(message.generation!==generation||!active.includes(id))return;
    switch(message.type){
      case 'chart.snapshot': {
        const incoming=message.chart;
        const pending=deltas.get(incoming.instrumentId);
        charts.set({...incoming,bars:mergeBars(incoming.bars,pending?.bars??[]),
          oi:mergeChartOi(incoming.oi,pending?.oi).slice(-20_000),liq:mergePoints(incoming.liq,pending?.liq??[])});
        break;
      }
      case 'chart.invalidate':
        clearTimeout(refresh);
        refresh=setTimeout(()=>{if(ws.readyState===WebSocket.OPEN)subscribe(ws,active);},180);
        break;
      case 'chart.patch': {
        const prior=deltas.get(message.instrumentId)??blankChart(message.instrumentId);
        deltas.set(message.instrumentId,{...prior,bars:mergeBars(prior.bars,[message.bar]).slice(-30)});
        const chart=charts.get(message.instrumentId)??blankChart(message.instrumentId);
        charts.set({...chart,bars:mergeBars(chart.bars,[message.bar])});
        break;
      }
      case 'chart.panels': {
        const patch=(chart:Chart)=>({...chart,oi:message.oi?mergeChartOi(chart.oi,[message.oi]).slice(-20_000):chart.oi,
          liq:message.liq?mergePoints(chart.liq,[message.liq]):chart.liq});
        deltas.set(message.instrumentId,patch(deltas.get(message.instrumentId)??blankChart(message.instrumentId)));
        charts.set(patch(charts.get(message.instrumentId)??blankChart(message.instrumentId)));
        break;
      }
    }
  }
  return {subscribe,receive,reset};
}

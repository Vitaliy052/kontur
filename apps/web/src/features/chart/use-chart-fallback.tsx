import {createContext,useContext,useEffect,useMemo,useState} from 'react';
import type {Bar,Exchange,SourceState} from '../../../../../packages/contracts/src/market.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {api} from '../../api.ts';
import {mergeChartBars} from './chart-data.ts';
import {useLiveBars} from './use-live-bars.ts';

type FallbackStatus='pending'|'ready'|'unavailable';
type FallbackBar={bar:Bar;asOf:number};
type Fallback={key:string;bars:Map<number,FallbackBar>;status:FallbackStatus};
type CandleSnapshot={bars:Bar[];asOf:number};
type ChartFeed={sources:Partial<Record<Exchange,SourceState>>;socketInterrupted:boolean;lastTrades:ReadonlyMap<string,number>};
const pollMs=8000;
const clock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',
  hour:'2-digit',minute:'2-digit',second:'2-digit'});

export const ChartFeedContext=createContext<ChartFeed|undefined>(undefined);

export function useChartFallback(id:string,frame:ChartFrame,live=true) {
  const feed=useContext(ChartFeedContext);
  const source=feed?.sources[id.split(':')[0] as Exchange];
  const degraded=live&&(feed?.socketInterrupted===true||
    (source?.unavailableIds?.includes(id)??source?.state==='recovering'));
  const key=id+'|'+frame;
  const [state,setState]=useState<Fallback>();
  useEffect(()=>{
    if(!degraded) return;
    const controller=new AbortController();
    const params=new URLSearchParams({instrumentId:id,frame});
    let next:ReturnType<typeof setTimeout>;
    setState(prior=>({key,bars:prior?.key===key?prior.bars:new Map(),status:'pending'}));

    async function refresh() {
      try {
        const {bars,asOf}=await api<CandleSnapshot>('chart-current?'+params,{signal:controller.signal});
        if(controller.signal.aborted) return;
        setState(prior=>{
          const current=new Map(prior?.key===key?prior.bars:undefined);
          for(const bar of bars) if((current.get(bar.openAt)?.asOf??-1)<=asOf) current.set(bar.openAt,{bar,asOf});
          const retained=current.size>1000?new Map([...current].sort(([a],[b])=>a-b).slice(-1000)):current;
          return {key,bars:retained,status:bars.length?'ready':'unavailable'};
        });
      } catch {
        if(!controller.signal.aborted) setState(prior=>({key,bars:prior?.key===key?prior.bars:new Map(),status:'unavailable'}));
      } finally {
        if(!controller.signal.aborted) next=setTimeout(()=>void refresh(),pollMs);
      }
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(next);};
  },[degraded,key,id,frame]);
  const current=live&&state?.key===key?state:undefined;
  return {degraded,bars:current?.bars,status:degraded?current?.status??'pending':undefined,lastTradeAt:feed?.lastTrades.get(id)};
}

export function useFallbackBars(bars:Bar[],frame:ChartFrame,fallback:Map<number,FallbackBar>|undefined,
  quote?:Bar,nativeAsOf=0) {
  const current=useMemo(()=>{
    if(!fallback?.size) return {bars,asOf:nativeAsOf};
    const existing=new Map(bars.map(bar=>[bar.openAt,bar]));
    const native:Bar[]=[];
    let asOf=nativeAsOf;
    for(const {bar,asOf:readAt} of fallback.values()) {
      const previous=existing.get(bar.openAt);
      if(previous&&(readAt<=nativeAsOf||(previous.lastTradeAt??0)>readAt||(previous.final&&!bar.final))) continue;
      native.push(bar);
      asOf=Math.max(asOf,readAt);
    }
    return {bars:native.length?mergeChartBars(bars,native):bars,asOf};
  },[bars,fallback,nativeAsOf]);
  return useLiveBars(current.bars,quote,frame,current.asOf);
}

export function ChartFeedNotice({status,lastTradeAt}:{status:FallbackStatus;lastTradeAt?:number}) {
  return <div className="chart-feed-notice" role="status">
    <span>{status==='ready'?'Свечи через REST':status==='unavailable'?'Свечи временно не обновляются':'Поток прерван'}</span>
    <span>Последняя сделка {lastTradeAt===undefined?'неизвестна':<time dateTime={new Date(lastTradeAt).toISOString()}>
      {clock.format(lastTradeAt)} МСК
    </time>}</span>
  </div>;
}

import {createContext,useContext,useEffect,useMemo,useState} from 'react';
import type {Bar,Exchange,SourceState} from '../../../../../packages/contracts/src/market.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {frameMs} from '../../../../../packages/contracts/src/time.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {api} from '../../api.ts';
import {mergeChartBars} from './chart-data.ts';
import type {LiveQuote} from './chart-data.ts';
import {useLiveBars} from './use-live-bars.ts';

type FallbackBar={bar:Bar;asOf:number};
type Fallback={key:string;bars:Map<number,FallbackBar>};
type CandleSnapshot={bars:Bar[];asOf:number};
type ChartFeed={sources:Partial<Record<Exchange,SourceState>>;socketInterrupted:boolean};
const pollMs=8000;
const quoteIdleMs=20_000;

export const ChartFeedContext=createContext<ChartFeed|undefined>(undefined);

function readCurrentCandles(id:string,frame:ChartFrame,signal:AbortSignal){
  const params=new URLSearchParams({instrumentId:id,frame});
  return api<CandleSnapshot>('chart-current?'+params,{signal:AbortSignal.any([signal,AbortSignal.timeout(15_000)])});
}

function useSourceFeed(id:string) {
  const feed=useContext(ChartFeedContext);
  const source=feed?.sources[id.split(':')[0] as Exchange];
  return {off:source?.state==='off',interrupted:feed?.socketInterrupted===true||
    (source?.unavailableIds?.includes(id)??source?.state==='recovering')};
}

export function useInstrumentQuote(id:string,chart:Chart|undefined,live=true) {
  const {off,interrupted}=useSourceFeed(id);
  const trade=useMemo(()=>chart?.bars.findLast(bar=>bar.lastTradeAt!==undefined),[chart?.bars]);
  const socketQuote=useMemo(()=>trade?.lastTradeAt===undefined?undefined:{at:trade.lastTradeAt,price:trade.close},[trade]);
  const [idle,setIdle]=useState(false);
  const [snapshot,setSnapshot]=useState<{id:string;quote:LiveQuote}>();
  const chartOnly=chart?.status==='История';
  const rest=live&&!off&&(interrupted||chartOnly||idle);
  useEffect(()=>{
    setIdle(false);
    if(!live||off||chartOnly||interrupted)return;
    const timer=setTimeout(()=>setIdle(true),quoteIdleMs);
    return ()=>clearTimeout(timer);
  },[id,live,off,chartOnly,interrupted,socketQuote?.at]);
  useEffect(()=>{
    if(!rest)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let delay=5000;
    async function refresh(){
      try{
        const {bars,asOf}=await readCurrentCandles(id,'1m',controller.signal);
        if(controller.signal.aborted)return;
        const candle=bars.findLast(bar=>bar.openAt<=asOf&&Number(bar.turnover)>0);
        if(candle){
          // A one-minute candle bounds the last trade even if the REST response omits its exact time.
          const at=candle.lastTradeAt??Math.min(asOf,candle.openAt+frameMs('1m')-1);
          setSnapshot(previous=>previous?.id===id&&previous.quote.at>at?previous:{id,quote:{at,price:candle.close}});
        }
        delay=5000;
      }catch{
        delay=Math.min(30_000,delay*2);
      }finally{
        if(!controller.signal.aborted)timer=setTimeout(()=>void refresh(),delay);
      }
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[id,rest]);
  const restQuote=snapshot?.id===id?snapshot.quote:undefined;
  const stream=chartOnly?undefined:socketQuote;
  const latest=(restQuote?.at??-1)>(stream?.at??-1)?restQuote:stream;
  const quote=live&&(restQuote||!rest)?latest:undefined;
  return {quote,rest};
}

export function useChartFallback(id:string,frame:ChartFrame,live=true,force=false) {
  const {off,interrupted}=useSourceFeed(id);
  const degraded=live&&!off&&(interrupted||force);
  const key=id+'|'+frame;
  const [state,setState]=useState<Fallback>();
  useEffect(()=>{
    if(!degraded) return;
    const controller=new AbortController();
    let next:ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const {bars,asOf}=await readCurrentCandles(id,frame,controller.signal);
        if(controller.signal.aborted) return;
        setState(prior=>{
          const current=new Map(prior?.key===key?prior.bars:undefined);
          for(const bar of bars) if((current.get(bar.openAt)?.asOf??-1)<=asOf) current.set(bar.openAt,{bar,asOf});
          const retained=current.size>1000?new Map([...current].sort(([a],[b])=>a-b).slice(-1000)):current;
          return {key,bars:retained};
        });
      } catch {
        // Keep the last good bars and retry without interrupting the chart.
      } finally {
        if(!controller.signal.aborted) next=setTimeout(()=>void refresh(),pollMs);
      }
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(next);};
  },[degraded,key,id,frame]);
  const current=live&&state?.key===key?state:undefined;
  return {degraded,bars:current?.bars};
}

export function useFallbackBars(bars:Bar[],frame:ChartFrame,fallback:Map<number,FallbackBar>|undefined,
  quote?:LiveQuote,nativeAsOf=0) {
  const current=useMemo(()=>{
    if(!fallback?.size) return bars;
    const existing=new Map(bars.map(bar=>[bar.openAt,bar]));
    const native:Bar[]=[];
    for(const {bar,asOf:readAt} of fallback.values()) {
      const previous=existing.get(bar.openAt);
      if(previous&&(readAt<=nativeAsOf||(previous.lastTradeAt??0)>readAt||(previous.final&&!bar.final))) continue;
      native.push(bar);
    }
    return native.length?mergeChartBars(bars,native):bars;
  },[bars,fallback,nativeAsOf]);
  return useLiveBars(current,quote,frame);
}

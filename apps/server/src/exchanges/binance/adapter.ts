import {binanceBars,binanceCatalog,binanceTrade} from './normalize.ts';
import {binanceFunding,binanceLiquidation,binanceMark,binanceOi,binanceOiHistory} from './auxiliary.ts';
import {setTimeout as sleep} from 'node:timers/promises';
import {frameBucket,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {RestClient,type ChartRequest} from '../rest.ts';
import {batches,openSocket} from '../socket.ts';
import type {Adapter} from '../adapter.ts';
import {pairedStream,pairCounters} from './paired.ts';

export const binanceTransport = {
  rest:'https://fapi.binance.com', ws:'wss://fstream.binance.com/market/stream',
  weightPerMin:1000, historicalOiPerMinute:150, targetOiPeriodSec:30,
  subscriptionBatch:100, streamsPerConnection:300, rotationMs:23.75*60*60*1000, freshMs:45_000,
};
export function binanceAdapter(config=binanceTransport,network?:import('../chart-network.ts').ChartNetwork):Adapter {
  const rest=new RestClient(config.rest,config.weightPerMin,network);
  const oiHistory=new RestClient(config.rest,config.historicalOiPerMinute,network);
  const counters=pairCounters();
  function loadKlines(symbol:string,before:number,limit:number,signal:AbortSignal,frame:ChartFrame,request?:ChartRequest) {
    return rest.get<unknown[]>('/fapi/v1/klines?'+new URLSearchParams({
      symbol,interval:frame,endTime:String(before-1),limit:String(limit),
    }),limit<100?1:limit<500?2:limit<=1000?5:10,signal,request);
  }
  return {
    exchange:'binance',
    pairedStats:()=>({...counters}),
    grouping:{size:30,rotationMs:config.rotationMs-15*60_000},
    async loadFunding(signal) {
      return binanceFunding(await rest.get<unknown[]>('/fapi/v1/premiumIndex',10,signal,{background:true,purpose:'funding'}));
    },
    async loadUniverse(signal,onDiscard) {
      const info=await rest.get<{symbols:unknown[]}>('/fapi/v1/exchangeInfo',1,signal);
      const tickers=await rest.get<unknown[]>('/fapi/v1/ticker/24hr',40,signal);
      const items=binanceCatalog(info.symbols,tickers,Date.now());
      if(items.length<info.symbols.length) onDiscard?.(info.symbols.length-items.length,info.symbols.length);
      return items;
    },
    async loadHistory(symbol,before,limit,signal) {
      const rows=await loadKlines(symbol,before,limit,signal,'3m');
      return binanceBars(rows,before);
    },
    async loadChartBars(symbol,before,limit,signal,frame,request={}) {
      const cutoff=frameBucket(before,frame);
      if(cutoff<=0||limit<1) return [];
      const observedAt=Date.now();
      const rows=await loadKlines(symbol,cutoff,Math.min(1500,limit),signal,frame,request);
      return binanceBars(rows,cutoff,frame,observedAt).slice(-limit);
    },
    async loadOiHistory(symbol,before,limit,signal,period='5m') {
      const rows=await oiHistory.get<unknown[]>('/futures/data/openInterestHist?'+new URLSearchParams({
        symbol,period,limit:String(limit),endTime:String(before-1),
      }),1,signal,{background:true,purpose:'oi'});
      return binanceOiHistory(rows,symbol,before);
    },
    async pollOi(symbols,onEvent,signal) {
      let i=0;
      const inFlight=new Set<Promise<void>>();
      while(!signal.aborted) {
        const ids=symbols();
        if(!ids.length) {await sleep(1000,undefined,{signal});continue;}
        const symbol=ids[i++%ids.length];
        const delay=Math.max(60_000/(config.weightPerMin*0.7),config.targetOiPeriodSec*1000/ids.length);
        if(inFlight.size>=2) await Promise.race(inFlight);
        const work=rest.get<unknown>('/fapi/v1/openInterest?'+new URLSearchParams({symbol}),1,signal).then(body=>{
          const event=binanceOi(body,symbol,Date.now());
          if(event) onEvent(event);
        }).catch(error=>{
          if(!signal.aborted) console.warn('Binance OI:',error instanceof Error?error.message:String(error));
        }).finally(()=>inFlight.delete(work));
        inFlight.add(work);
        await sleep(delay,undefined,{signal}).catch(()=>{});
      }
      await Promise.allSettled(inFlight);
    },
    subscribe(symbols,onEvent,signal,scoped=false,onBadFrame) {
      const allowed=new Set(symbols);
      const streams=batches(symbols,config.streamsPerConnection).map((group,index)=>{
        const topics=group.flatMap(symbol=>{
          const s=symbol.toLowerCase();
          return scoped?[s+'@aggTrade',s+'@forceOrder',s+'@markPrice@1s']:[s+'@aggTrade'];
        });
        if(!scoped&&index===0) topics.push('!forceOrder@arr','!markPrice@arr@1s');
        const url=new URL(config.ws);
        const query=new URL(url.href+(url.search?'&':'?')+'streams='+topics.join('/')).href;
        const subscribeInUrl=url.pathname==='/market/stream'&&!url.searchParams.has('streams')&&!url.hash&&query.length<=7500;
        const commands=subscribeInUrl?[]:batches(topics,config.subscriptionBatch).map((params,i)=>({method:'SUBSCRIBE',params,id:i+1}));
        const open=(send:typeof onEvent)=>{
          const waiting=new Set(commands.map(x=>x.id));
          return openSocket({url:subscribeInUrl?query:config.ws,commands,freshMs:config.freshMs,rotationMs:config.rotationMs,onBadFrame,
          exchange:'binance',traffic:network?.streams,
          // Quotes alone can keep a stalled shard alive. Small groups may genuinely be quiet.
          tradeFreshMs:scoped&&group.length>=10?30_000:undefined,
          process(raw,at,classify) {
            const frame=JSON.parse(raw) as {id?:number;result?:unknown;code?:number;data?:unknown};
            if(frame.code!==undefined) return 'error';
            if(frame.id!==undefined && frame.result===null && waiting.delete(frame.id)) return 'ack';
            const data=frame.data??frame;
            if(Array.isArray(data)) {
              classify('quotes');
              let recognized=false;
              for(const mark of data) if(allowed.has(mark?.s)) {
                const event=binanceMark(mark,at);
                if(event) {send(event);recognized=true;}
              }
              return recognized?'market':'other';
            }
            const market=data as {s?:string;e?:string;st?:number;o?:{s?:string}};
            if(market.st===2) return 'other';
            if(!['aggTrade','forceOrder','markPriceUpdate'].includes(market.e??'')) return 'other';
            classify(market.e==='aggTrade'?'trades':market.e==='forceOrder'?'liquidations':'quotes');
            const symbol=market?.s??market?.o?.s;
            if(!symbol) return 'invalid';
            if(!allowed.has(symbol)) return 'other';
            const event=market.e==='aggTrade'?binanceTrade(raw,at):market.e==='forceOrder'?binanceLiquidation(market,at):binanceMark(market,at);
            if(event) send(event);
            if(event?.kind==='trade')return {tradeAt:event.eventAt};
            return event?'market':'invalid';
          }},signal);
        };
        return scoped&&group.length>=10?pairedStream(open,onEvent,signal,counters):open(onEvent);
      });
      const close=()=>{for(const stream of streams) stream.close();};
      return {ready:Promise.all(streams.map(stream=>stream.ready)).then(()=>{}),
        done:Promise.race(streams.map(stream=>stream.done)).then(reason=>{close();return reason;}),close,
        setPaused:paused=>streams.forEach(stream=>stream.setPaused?.(paused))};
    },
  };
}

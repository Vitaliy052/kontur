import {z} from 'zod';
import {bucket} from '../../../../../packages/contracts/src/market.ts';
import {frameBucket,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {OiPoint} from '../../../../../packages/contracts/src/wire.ts';
import type {Adapter,OiPeriod,Stream} from '../adapter.ts';
import {RestClient,type ChartRequest} from '../rest.ts';
import {batches,openSocket} from '../socket.ts';
import {bybitBars,bybitCatalog,bybitFunding,bybitMessages,bybitOiHistory} from './normalize.ts';

export const bybitTransport={
  rest:'https://api.bybit.com',ws:'wss://stream.bybit.com/v5/public/linear',
  weightPerMin:600,subscriptionBatch:100,symbolsPerSocket:100,rotationMs:23.75*60*60*1000,freshMs:45_000,
};
const envelope=z.object({retCode:z.number(),retMsg:z.string(),result:z.unknown(),time:z.number().optional()});
const linearList=z.object({category:z.literal('linear'),list:z.array(z.unknown()),nextPageCursor:z.string().optional(),
  symbol:z.string().optional()});
const klineIntervals:Record<ChartFrame,string>={'1m':'1','3m':'3','5m':'5','15m':'15','1h':'60','4h':'240','1d':'D'};
const oiIntervals:Record<OiPeriod,string>={'5m':'5min','15m':'15min','1h':'1h','4h':'4h'};

// Bybit returns escaped cursor tokens. URLSearchParams escapes their decoded value for the next request.
function cursorValue(cursor:string) {return decodeURIComponent(cursor);}

export function bybitAdapter(config=bybitTransport,network?:import('../chart-network.ts').ChartNetwork):Adapter & {
  loadOiHistory(symbol:string,before:number,limit:number,signal:AbortSignal,period?:OiPeriod):Promise<OiPoint[]>;
} {
  const rest=new RestClient(config.rest,config.weightPerMin,network);
  async function market(path:string,query:Record<string,string>,signal:AbortSignal,request?:ChartRequest) {
    const params=new URLSearchParams({category:'linear',...query});
    const raw=await rest.get<unknown>('/v5/market/'+path+'?'+params,1,signal,request);
    const response=envelope.parse(raw);
    if(response.retCode!==0) throw Error('Bybit REST '+response.retCode+' · '+path+' · '+response.retMsg);
    return {...linearList.parse(response.result),time:response.time};
  }
  async function loadKlines(symbol:string,before:number,limit:number,signal:AbortSignal,frame:ChartFrame,request?:ChartRequest) {
    const page=await market('kline',{
      symbol,interval:klineIntervals[frame],end:String(before-1),limit:String(Math.min(1000,limit)),
    },signal,request);
    if(page.symbol!==symbol) throw Error('Bybit вернул свечи другого инструмента');
    return page;
  }
  return {
    exchange:'bybit',
    grouping:{size:50,rotationMs:config.rotationMs-15*60_000},
    async loadFunding(signal) {
      return bybitFunding((await market('tickers',{},signal,{background:true,purpose:'funding'})).list);
    },
    async loadUniverse(signal,onDiscard) {
      const rows:unknown[]=[];
      const cursors=new Set<string>();
      const query:Record<string,string>={limit:'500'};
      while(true) {
        const page=await market('instruments-info',query,signal);
        rows.push(...page.list);
        if(!page.nextPageCursor) break;
        query.cursor=cursorValue(page.nextPageCursor);
        if(cursors.has(query.cursor)) throw Error('Bybit возвращает повторяющийся курсор инструментов');
        cursors.add(query.cursor);
      }
      const tickers=await market('tickers',{},signal);
      const items=bybitCatalog(rows,tickers.list,Date.now());
      if(items.length<rows.length) onDiscard?.(rows.length-items.length,rows.length);
      return items;
    },
    async loadHistory(symbol,before,limit,signal) {
      const cutoff=bucket(before);
      if(cutoff<=0||limit<1) return [];
      const page=await loadKlines(symbol,cutoff,limit,signal,'3m');
      return bybitBars(page.list,Math.min(before,page.time??before)).slice(-limit);
    },
    async loadChartBars(symbol,before,limit,signal,frame,request={}) {
      const cutoff=frameBucket(before,frame);
      if(cutoff<=0||limit<1) return [];
      const observedAt=Date.now();
      const page=await loadKlines(symbol,cutoff,limit,signal,frame,request);
      return bybitBars(page.list,cutoff,frame,page.time??observedAt).slice(-limit);
    },
    async loadOiHistory(symbol,before,limit,signal,period='5m') {
      const points=new Map<number,OiPoint>();
      const cursors=new Set<string>();
      const query:Record<string,string>={symbol,intervalTime:oiIntervals[period],endTime:String(before-1)};
      while(points.size<limit&&before>0) {
        query.limit=String(Math.min(200,limit-points.size));
        const page=await market('open-interest',query,signal,{background:true,purpose:'oi'});
        if(page.symbol!==symbol) throw Error('Bybit вернул OI другого инструмента');
        for(const point of bybitOiHistory(page.list,before)) points.set(point.time,point);
        if(!page.nextPageCursor) break;
        query.cursor=cursorValue(page.nextPageCursor);
        if(cursors.has(query.cursor)) throw Error('Bybit возвращает повторяющийся курсор OI');
        cursors.add(query.cursor);
      }
      return [...points.values()].sort((a,b)=>a.time-b.time).slice(-limit);
    },
    subscribe(symbols,onEvent,signal,_scoped,onBadFrame) {
      if(!symbols.length) throw Error('У Bybit нет инструментов для подписки');
      const streams=batches([...new Set(symbols)],config.symbolsPerSocket).map(symbolBatch=>{
        // Keep all topics on each socket within Bybit's total args length limit.
        const topics=symbolBatch.flatMap(symbol=>['publicTrade.'+symbol,'tickers.'+symbol,'allLiquidation.'+symbol]);
        const commands=batches(topics,config.subscriptionBatch).map((args,i)=>({op:'subscribe',req_id:String(i+1),args}));
        const waiting=new Set(commands.map(command=>command.req_id));
        return openSocket({
          exchange:'bybit',traffic:network?.streams,
          url:config.ws,commands,heartbeat:{op:'ping'},rotationMs:config.rotationMs,freshMs:config.freshMs,onBadFrame,
          process:bybitMessages(new Set(symbolBatch),waiting,onEvent),
        },signal);
      });
      return aggregateStreams(streams);
    },
  };
}

function aggregateStreams(streams:Stream[]):Stream {
  const close=()=>{for(const stream of streams) stream.close();};
  const ready=Promise.all(streams.map(stream=>stream.ready)).then(()=>{});
  void ready.catch(()=>{});
  const done=Promise.race(streams.map(stream=>stream.done)).then(reason=>{
    close();
    return reason;
  });
  return {ready,done,close,setPaused:paused=>streams.forEach(stream=>stream.setPaused?.(paused))};
}

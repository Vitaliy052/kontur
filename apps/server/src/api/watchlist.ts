import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import {exchangeSchema,instrumentSchema,timeSchema} from '../../../../packages/contracts/src/market.ts';
import type {Exchange,Instrument,InstrumentQuote,WatchlistRow} from '../../../../packages/contracts/src/market.ts';
import {chartFrames,frameBucket,frameMs} from '../../../../packages/contracts/src/time.ts';
import type {OiPoint} from '../../../../packages/contracts/src/wire.ts';
import type {Adapter,OiPeriod} from '../exchanges/adapter.ts';
import type {Store} from '../storage/store.ts';
import type {NativeChartSource} from '../market/chart-history.ts';
import {natr5m} from '../market/instrument-metrics.ts';
import {SharedRead} from '../market/shared-read.ts';
import {whileConnected} from './client-signal.ts';

const watchQuery=z.object({exchange:exchangeSchema.default('binance'),
  natr:z.enum(['visible','market']).default('visible'),
  priority:z.string().max(1100).default('').transform(value=>value?value.split(','):[]).pipe(z.array(instrumentSchema).max(18))});
const instrumentQuery=z.object({instrumentId:instrumentSchema});
const oiQuery=z.object({instrumentId:instrumentSchema,frame:z.enum(chartFrames),from:z.coerce.number().pipe(timeSchema),
  before:z.coerce.number().pipe(timeSchema).optional()});

export function registerWatchlistRoutes(app:FastifyInstance,store:Store,adapters:Record<'binance'|'bybit',Adapter>,
  stop:AbortSignal,native?:NativeChartSource) {
  const natrCache=new Map<string,{before:number;value:number|null;retryAt?:number}>();
  const scheduled=new Set<string>();
  const waiting:{id:string;before:number}[]=[];
  const admittedAt=new Map<Exchange,number>();
  const nextSymbol=new Map<Exchange,number>();
  let active=0;
  function pump() {
    if(!native||stop.aborted) return;
    while(active<2&&waiting.length) {
      const {id,before}=waiting.shift()!;
      active++;
      void native(id,before,96,'5m',AbortSignal.any([stop,AbortSignal.timeout(12_000)]),{background:true}).then(bars=>{
        natrCache.set(id,{before,value:natr5m(bars,before)});
        if(natrCache.size>2048) natrCache.delete(natrCache.keys().next().value!);
      }).catch(()=>{
        natrCache.set(id,{before,value:null,retryAt:Date.now()+30_000});
      }).finally(()=>{
        scheduled.delete(id);
        active--;
        pump();
      });
    }
  }
  function requestNatr(exchange:Exchange,rows:Instrument[],priority:string[],market:boolean) {
    const now=Date.now();
    const before=frameBucket(now,'5m');
    // Reuse a complete 5m window from an open chart without queueing REST.
    if(native?.peek)for(const {id} of rows){
      const hit=natrCache.get(id);
      if(hit?.before===before&&hit.value!==null)continue;
      const local=native.peek(id,before,96,'5m');
      if(local.length!==96||local.some(b=>!b.final||b.quality==='partial'))continue;
      natrCache.set(id,{before,value:natr5m(local,before)});
      if(natrCache.size>2048)natrCache.delete(natrCache.keys().next().value!);
    }
    if(!market&&!priority.length)return;
    // Leave room for the other exchange when the market grid requests both at once.
    let pending=[...scheduled].filter(id=>id.startsWith(exchange+':')).length;
    if(!native||stop.aborted||!rows.length||pending>=6||now-(admittedAt.get(exchange)??-Infinity)<6000) return;
    const catalogue=new Set(rows.map(row=>row.id));
    function schedule(id:string) {
      const hit=natrCache.get(id);
      if(!catalogue.has(id)||scheduled.has(id)||hit?.before===before&&(!hit.retryAt||hit.retryAt>now)) return;
      scheduled.add(id);
      admittedAt.set(exchange,now);
      pending++;
      waiting.push({id,before});
    }
    for(const id of priority) {
      if(pending>=3) break;
      schedule(id);
    }
    if(!market){pump();return;}
    let index=(nextSymbol.get(exchange)??0)%rows.length;
    for(let scanned=0;scanned<rows.length&&pending<6;scanned++) {
      schedule(rows[index].id);
      index=(index+1)%rows.length;
    }
    nextSymbol.set(exchange,index);
    pump();
  }
  app.get('/api/watchlist/instrument',async(request,reply)=>{
    const query=instrumentQuery.safeParse(request.query);
    if(!query.success)return reply.code(400).send({error:'Некорректный инструмент'});
    const {instrumentId:id}=query.data;
    const row=await store.chartInstrument(id);
    const quote:InstrumentQuote=row?.status==='trading'
      ?{id,status:'trading',turnover24h:row.turnover24h,priceChange24h:row.priceChange24h}
      :{id,status:row?.status==='inactive'?'inactive':'unknown'};
    return quote;
  });

  app.get('/api/watchlist',async(request,reply)=>{
    const query=watchQuery.safeParse(request.query);
    if(!query.success) return reply.code(400).send({error:'Некорректный фильтр списка наблюдения'});
    const {exchange,priority}=query.data;
    const market=await store.watchlist(exchange);
    if(!reply.raw.destroyed)requestNatr(exchange,market,priority,query.data.natr==='market');
    // At six rows per batch the opt-in market scan can take longer than
    // one candle. Preserve its progress with the original close timestamp.
    const now=Date.now();
    const cutoff=query.data.natr==='market'?now-15*60_000:frameBucket(now,'5m');
    return market.map(({id,symbol,exchange,priceChange24h,trades24h,volatility24h,turnover24h}):WatchlistRow=>{
      const hit=natrCache.get(id);
      const natr5m=hit&&hit.before>=cutoff&&hit.before<=now?hit.value:null;
      return {id,symbol,exchange,turnover24h:turnover24h??null,priceChange24h:priceChange24h??null,trades24h:trades24h??null,
        volatility24h:volatility24h??null,natr5m,natrAsOf:natr5m==null?undefined:hit?.before};
    });
  });

  const oiCache=new Map<string,{expires:number;points:SharedRead<OiPoint[]>}>();
  let pendingOi=0;
  app.get('/api/chart-oi',async(request,reply)=>{
    const query=oiQuery.safeParse(request.query);
    if(!query.success) return reply.code(400).send({error:'Некорректный диапазон OI'});
    if(!native) return [];
    const {instrumentId:id,frame,from}=query.data;
    const before=Math.min(query.data.before??Infinity,Date.now()+1);
    if(from>=before) return [];
    let period:OiPeriod=frameMs(frame)>=frameMs('1h')?'1h':frame==='15m'?'15m':'5m';
    if(frameMs(frame)>=frameMs('4h')&&before-from>500*frameMs('1h')) period='4h';
    const step=frameMs(period);
    const last=frameBucket(before-1,period)+1;
    const limit=Math.min(500,Math.max(1,Math.ceil((last-from)/step)+1));
    const key=[id,period,last,limit].join('|');
    let cached=oiCache.get(key);
    if(!cached||cached.points.cancelled||cached.expires<=Date.now()) {
      if(pendingOi>=8) return reply.code(503).send({error:'История OI загружается'});
      const venue=adapters[id.startsWith('binance:')?'binance':'bybit'];
      if(!venue.loadOiHistory||(await store.chartInstrument(id))?.status!=='trading') return [];
      cached=oiCache.get(key);
      if(!cached||cached.points.cancelled||cached.expires<=Date.now()) {
        if(pendingOi>=8) return reply.code(503).send({error:'История OI загружается'});
        if(reply.raw.destroyed)return [];
        pendingOi++;
        const points=new SharedRead<OiPoint[]>(signal=>venue.loadOiHistory!(id.split(':')[2],last,limit,AbortSignal.any([stop,signal,AbortSignal.timeout(8000)]),period)
          .catch(error=>{
            if(oiCache.get(key)?.points===points) oiCache.delete(key);
            throw error;
          }).finally(()=>{pendingOi--;}));
        cached={expires:Date.now()+90_000,points};
        oiCache.set(key,cached);
        if(oiCache.size>96) oiCache.delete(oiCache.keys().next().value!);
      }
    }
    const {points}=cached;
    try{return (await whileConnected(reply,signal=>points.read(signal))).filter(point=>point.time>=from&&point.time<before);}
    catch{return reply.code(503).send({error:'История OI временно недоступна'});}
  });
}

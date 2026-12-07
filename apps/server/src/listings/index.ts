import type {FastifyInstance} from 'fastify';
import type {Pool} from 'pg';
import {z} from 'zod';
import {readGateListings} from './gate.ts';
import {readOkxListings} from './okx.ts';
import {readBitgetListings} from './bitget.ts';
import {readMexcListings} from './mexc.ts';
import {readBingxListings} from './bingx.ts';
import type {ImportResult} from './normalize.ts';
import {readBybitListings} from './bybit.ts';
import {readBinanceListings} from './binance.ts';
import {listingSymbol,officialAnnouncementUrl} from './normalize.ts';
import type {ListingExchange} from './normalize.ts';
import {ListingStore} from './store.ts';
import {listingExchanges} from './venues.ts';
import {reconcileTradingListings} from './trading.ts';

const timestamp=z.number().int().positive().max(253402300799999).nullable();
const manualInput=z.strictObject({
  exchange:z.enum(listingExchanges),
  market:z.enum(['spot','perpetual']),
  symbol:z.string().trim().min(2).max(43),
  status:z.enum(['announced','postponed','cancelled','launched']),
  startsAt:timestamp,depositsAt:timestamp,publishTime:timestamp,
  title:z.string().trim().min(1).max(500),
  url:z.string().trim().max(2048),
  version:z.number().int().positive().optional(),
});
const eventId=z.object({id:z.uuid()});
const reviewId=z.object({id:z.string().regex(/^(?:(?:art|blt)[a-f0-9]+|[a-f0-9]{32}|(?:gate|bingx|okx|bitget|mexc):[a-z0-9-]+)$/).max(120)});
const calendarQuery=z.strictObject({
  month:z.string().regex(/^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/).optional(),
  archiveOffset:z.coerce.number().int().min(0).max(10_000).default(0),
  exchange:z.enum(listingExchanges).optional(),
  market:z.enum(['spot','perpetual']).optional(),
});
const sources:Record<ListingExchange,{load:(signal:AbortSignal)=>Promise<(ImportResult&{articleUnavailable?:boolean})[]>;interval:number}>={
  binance:{load:readBinanceListings,interval:2*60_000},
  bybit:{load:readBybitListings,interval:15*60_000},
  gate:{load:readGateListings,interval:15*60_000},
  bingx:{load:readBingxListings,interval:15*60_000},
  okx:{load:readOkxListings,interval:15*60_000},
  bitget:{load:readBitgetListings,interval:15*60_000},
  mexc:{load:readMexcListings,interval:15*60_000},
};

export function registerListings(app:FastifyInstance,pool:Pool) {
  const store=new ListingStore(pool);
  app.get('/api/listings',async(request,reply)=>{
    const parsed=calendarQuery.safeParse(request.query);
    if(!parsed.success) return reply.code(400).send({error:'Некорректные параметры календаря'});
    return store.calendar(Date.now(),parsed.data.archiveOffset,parsed.data);
  });
  app.get('/api/listings/:id/history',async(request,reply)=>{
    const params=eventId.safeParse(request.params);
    if(!params.success) return reply.code(400).send({error:'Некорректный идентификатор листинга'});
    return await store.history(params.data.id)??reply.code(404).send({error:'Листинг не найден'});
  });
  for(const method of ['POST','PATCH'] as const) {
    app.route({method,url:method==='POST'?'/api/listings':'/api/listings/:id',handler:async(request,reply)=>{
      const parsed=manualInput.safeParse(request.body);
      const params=eventId.safeParse(request.params);
      if(!parsed.success || (method==='PATCH'&&(!params.success||parsed.data.version===undefined)) ||
        (method==='POST'&&parsed.data.version!==undefined)) return reply.code(400).send({error:'Заполни поля листинга'});
      const {version,...value}=parsed.data;
      const symbol=listingSymbol(value.market,value.symbol);
      const official=officialAnnouncementUrl(value.exchange,value.url);
      if(!symbol||!official) return reply.code(400).send({error:'Укажи торговую пару и ссылку на официальный анонс выбранной биржи'});
      const result=await store.manual({...value,symbol,url:official.url,announcementId:official.id},Date.now(),
        params.success&&version!==undefined?{id:params.data.id,version}:undefined);
      if(result.result==='missing') return reply.code(404).send({error:'Листинг не найден'});
      if(result.result==='conflict') return reply.code(409).send({error:'Запись уже существует или изменилась. Обнови календарь.'});
      return reply.code(method==='POST'?201:200).send(result.listing);
    }});
  }
  app.post('/api/listings/reviews/:id/dismiss',async(request,reply)=>{
    const params=reviewId.safeParse(request.params);
    if(!params.success) return reply.code(400).send({error:'Некорректный идентификатор анонса'});
    if(!await store.dismiss(params.data.id,Date.now())) return reply.code(404).send({error:'Анонс не найден'});
    return {ok:true};
  });

  const controller=new AbortController();
  const timers=new Map<ListingExchange,NodeJS.Timeout>();
  const work=new Map<ListingExchange,Promise<void>>();
  function poll(exchange:ListingExchange) {
    const signal=controller.signal;
    if(signal.aborted) return;
    const {load,interval}=sources[exchange];
    const task=(async()=>{
      try {
        const articles=await load(signal);
        signal.throwIfAborted();
        await store.applyOfficial(exchange,articles,Date.now());
      } catch(error) {
        if(signal.aborted) return;
        if(exchange==='binance') {
          const message=error instanceof Error?error.message:String(error);
          const cause=error instanceof Error?error.cause as {code?:string}|undefined:undefined;
          console.warn('Календарь Binance:',[message,cause?.code].filter(Boolean).join(' · '));
        } else app.log.warn({err:error,exchange},'Сбой обновления календаря');
        try {await store.sourceFailure(exchange,Date.now());}
        catch(storageError) {app.log.error({err:storageError},'Сбой сохранения статуса календаря');}
      }
      if(!signal.aborted) {
        try {
          const result=await reconcileTradingListings(store,exchange,signal);
          if(result.unavailableMarkets.length) app.log.warn({exchange,markets:result.unavailableMarkets},'Не удалось сверить торгуемые листинги');
        } catch(error) {
          if(!signal.aborted) app.log.warn({err:error,exchange},'Сбой сверки торгуемых листингов');
        }
      }
    })().finally(()=>{
      if(!signal.aborted) timers.set(exchange,setTimeout(()=>poll(exchange),interval).unref());
    });
    work.set(exchange,task);
  }
  const lifecycle={
    start(){if(!work.size) listingExchanges.forEach((exchange,index)=>{if(index===0)poll(exchange);else timers.set(exchange,setTimeout(()=>poll(exchange),index*1500).unref());});},
    async stop(){controller.abort();for(const timer of timers.values()) clearTimeout(timer);await Promise.allSettled(work.values());},
  };
  app.addHook('preClose',()=>lifecycle.stop());
  return lifecycle;
}

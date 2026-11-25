import type {FastifyInstance} from 'fastify';
import type {Pool} from 'pg';
import {z} from 'zod';
import {readBybitListings} from './bybit.ts';
import {listingSymbol,officialAnnouncementUrl} from './normalize.ts';
import {ListingStore} from './store.ts';

const timestamp=z.number().int().positive().max(253402300799999).nullable();
const manualInput=z.strictObject({
  exchange:z.enum(['binance','bybit']),
  market:z.enum(['spot','perpetual']),
  symbol:z.string().trim().min(2).max(43),
  status:z.enum(['announced','postponed','cancelled','launched']),
  startsAt:timestamp,depositsAt:timestamp,publishTime:timestamp,
  title:z.string().trim().min(1).max(500),
  url:z.string().trim().max(2048),
  version:z.number().int().positive().optional(),
});
const eventId=z.object({id:z.uuid()});
const reviewId=z.object({id:z.string().regex(/^(?:art|blt)[a-f0-9]+$/).max(80)});
const calendarQuery=z.strictObject({
  archiveOffset:z.coerce.number().int().min(0).max(10_000).default(0),
  exchange:z.enum(['binance','bybit']).optional(),
  market:z.enum(['spot','perpetual']).optional(),
});
const pollEvery=15*60*1000;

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
  let timer:NodeJS.Timeout|undefined;
  let work:Promise<void>|undefined;
  function poll() {
    const signal=controller.signal;
    if(signal.aborted) return;
    work=(async()=>{
      try {
        const articles=await readBybitListings(signal);
        signal.throwIfAborted();
        await store.applyBybit(articles,Date.now());
      } catch(error) {
        if(signal.aborted) return;
        app.log.warn({err:error},'Сбой обновления календаря Bybit');
        try {await store.bybitFailure(Date.now());}
        catch(storageError) {app.log.error({err:storageError},'Сбой сохранения статуса календаря');}
      }
    })().finally(()=>{
      if(!signal.aborted) timer=setTimeout(poll,pollEvery).unref();
    });
  }
  const lifecycle={
    start(){if(!work) poll();},
    async stop(){controller.abort();if(timer) clearTimeout(timer);await work;},
  };
  app.addHook('preClose',()=>lifecycle.stop());
  return lifecycle;
}

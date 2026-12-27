import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {instrumentSchema,timeSchema} from '../../../../packages/contracts/src/market.ts';
import {playbookStep,recentBinance,recentWindow,secondFrames,utcDay} from '../../../../packages/contracts/src/playbook.ts';
import {RestClient} from '../exchanges/rest.ts';
import {RecentBinance} from '../playbook/recent.ts';
import type {ChartNetwork} from '../exchanges/chart-network.ts';
import type {Store} from '../storage/store.ts';
import {ArchiveDenied,ArchiveMissing,NetworkDisabled,TradeArchive} from '../playbook/archive.ts';
import {candles} from '../playbook/trades.ts';
import {DayCache} from '../playbook/day-cache.ts';
import {whileConnected} from './client-signal.ts';

const query=z.object({instrumentId:instrumentSchema,frame:z.enum(secondFrames),
  before:z.coerce.number().pipe(timeSchema),limit:z.coerce.number().int().min(1).max(480)}).strict();

export function registerPlaybook(app:FastifyInstance,store:Pick<Store,'chartInstrument'>,stop:AbortSignal,
  network?:ChartNetwork,archive=new TradeArchive(undefined,network?new DayCache():undefined),
  recent=new RecentBinance(new RestClient(process.env.BINANCE_REST??'https://fapi.binance.com',400,network))){
  app.get('/api/playbook/seconds',async(request,reply)=>{
    const parsed=query.safeParse(request.query);
    if(!parsed.success)return reply.code(400).send({error:'Некорректный запрос секундных свечей.'});
    const {instrumentId,frame,before,limit}=parsed.data;
    const step=playbookStep(frame),from=before-limit*step,start=utcDay(from);
    if(before%step||start!==utcDay(before-1)||from<Date.UTC(2019,8,1))
      return reply.code(400).send({error:'Выберите интервал в пределах одних биржевых суток.'});
    if(before>utcDay(Date.now()))return reply.code(404).send({error:'Торговый день ещё не завершён. Выберите более раннюю дату.'});
    const instrument=await store.chartInstrument(instrumentId);
    if(!instrument)return reply.code(404).send({error:'Инструмент отсутствует в каталоге.'});
    const short=recentBinance(instrumentId,from)&&before-from<=recentWindow;
    try{
      return await whileConnected(reply,async signal=>{
        const active=AbortSignal.any([signal,stop]);
        const meta={instrumentId,tickSize:instrument.tickSize};
        const day=short?await archive.cached(instrumentId,start,active):
          await archive.read(instrumentId,start,active,network?.signal);
        if(day)return {...meta,aggregated:day.aggregated,bars:candles(day,start,from,before,step)};
        const block=await recent.read(instrumentId,from,before,active,network?.signal);
        return {...meta,aggregated:true,bars:candles(block,from,from,before,step)};
      },350);
    }catch(error){
      if(error instanceof ArchiveMissing)return reply.code(404).send({error:'За этот день биржа не опубликовала архив сделок.'});
      if(error instanceof ArchiveDenied)return reply.code(503).send({error:'Биржа отклонила запрос к архиву. Попробуйте позже.'});
      if(error instanceof NetworkDisabled||network?.signal.aborted)
        return reply.code(503).send({error:'Загрузка с бирж отключена. Этого дня пока нет в кэше.'});
      if(!reply.raw.destroyed)request.log.warn({err:error,instrumentId,start,short},'Загрузка сделок плэйбука');
      return reply.code(503).send({error:short?'Binance не вернула весь участок сделок. Повторите загрузку.':
        'Загрузка архива прервалась. Повторите попытку.'});
    }
  });
}

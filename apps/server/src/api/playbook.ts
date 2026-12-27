import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {instrumentSchema,timeSchema} from '../../../../packages/contracts/src/market.ts';
import {playbookStep,secondFrames,utcDay} from '../../../../packages/contracts/src/playbook.ts';
import type {ChartNetwork} from '../exchanges/chart-network.ts';
import type {Store} from '../storage/store.ts';
import {ArchiveMissing,NetworkDisabled,TradeArchive} from '../playbook/archive.ts';
import {candles} from '../playbook/trades.ts';
import {whileConnected} from './client-signal.ts';

const query=z.object({instrumentId:instrumentSchema,frame:z.enum(secondFrames),
  before:z.coerce.number().pipe(timeSchema),limit:z.coerce.number().int().min(1).max(480)}).strict();

export function registerPlaybook(app:FastifyInstance,store:Pick<Store,'chartInstrument'>,stop:AbortSignal,
  network?:ChartNetwork,archive=new TradeArchive()){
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
    try{
      const day=await whileConnected(reply,signal=>archive.read(instrumentId,start,
        AbortSignal.any([signal,stop]),network?.signal),350);
      return {instrumentId,tickSize:instrument.tickSize,bars:candles(day,start,from,before,step)};
    }catch(error){
      if(error instanceof ArchiveMissing)return reply.code(404).send({error:'Архив сделок за выбранную дату недоступен на бирже.'});
      if(error instanceof NetworkDisabled||network?.signal.aborted)
        return reply.code(503).send({error:'Загрузка с бирж отключена. Этого дня пока нет в кэше.'});
      if(!reply.raw.destroyed)request.log.warn({err:error,instrumentId,start},'Загрузка сделок плэйбука');
      return reply.code(503).send({error:'Не удалось загрузить полный архив сделок. Повторите попытку.'});
    }
  });
}

import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {instrumentSchema} from '../../../../packages/contracts/src/market.ts';
import {exchangeName} from '../../../../packages/contracts/src/exchanges.ts';
import {vatagaGroup} from '../../../../packages/contracts/src/vataga.ts';

const command=z.object({instrumentId:instrumentSchema,group:vatagaGroup.default(1)}).strict();
const accepted=z.object({status:z.literal('ok')});

export function registerVataga(app:FastifyInstance,send:typeof fetch=fetch){
  // Two overlapping requests could leave the terminal on the older selection.
  let busy=false;
  app.post('/api/vataga/open',async(request,reply)=>{
    const body=command.safeParse(request.body);
    if(!body.success)return reply.code(400).send({error:'Некорректный инструмент'});
    if(busy)return reply.code(409).send({error:'Vataga ещё обрабатывает предыдущую команду'});
    const {instrumentId:id,group}=body.data;
    const exchange=exchangeName(id),ticker=id.split(':')[2];
    const url=`http://localhost:5005/api/open/kontur/${exchange}/F/${encodeURIComponent(ticker)}/group/${group}`;
    busy=true;
    try{
      const response=await send(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(3000)});
      if(response.status===404)return reply.code(422).send({error:`Vataga не приняла ${ticker} · ${exchange} Futures · группа ${group}`});
      if(!response.ok||!accepted.safeParse(await response.json()).success){
        return reply.code(502).send({error:'Vataga не подтвердила смену инструмента'});
      }
      return {ok:true};
    }catch(error){
      if(error instanceof Error&&error.name==='TimeoutError'){
        return reply.code(504).send({error:'Нет ответа от Vataga. Проверь инструмент в терминале'});
      }
      return reply.code(503).send({error:'Проверь, что Vataga запущена и включена «Интеграция приложений»'});
    }finally{busy=false;}
  });
}

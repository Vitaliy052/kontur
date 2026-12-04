import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import {PriceAlertService,priceAlertInput,priceAlertPatch} from './service.ts';
const params=z.object({id:z.uuid()});
const version=z.number().int().positive();
export function registerPriceAlertRoutes(app:FastifyInstance,service:PriceAlertService){
 app.get('/api/price-alerts',()=>service.snapshot());
 app.post('/api/price-alerts',async(request,reply)=>{
  const body=priceAlertInput.safeParse(request.body);if(!body.success)return reply.code(400).send({error:'Проверь инструмент и цену уровня'});
  return reply.code(201).send(await service.create(body.data));
 });
 app.patch('/api/price-alerts/:id',async(request,reply)=>{
  const p=params.safeParse(request.params),body=priceAlertPatch.extend({expectedVersion:version}).safeParse(request.body);
  if(!p.success||!body.success)return reply.code(400).send({error:'Некорректный уровень'});
  const {expectedVersion,...patch}=body.data;return service.update(p.data.id,expectedVersion,patch);
 });
 app.delete('/api/price-alerts/:id',async(request,reply)=>{
  const p=params.safeParse(request.params),body=z.object({expectedVersion:version}).strict().safeParse(request.body);
  if(!p.success||!body.success)return reply.code(400).send({error:'Некорректный уровень'});
  return service.remove(p.data.id,body.data.expectedVersion);
 });
}

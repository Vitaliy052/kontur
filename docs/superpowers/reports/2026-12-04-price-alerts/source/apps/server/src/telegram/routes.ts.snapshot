import type {FastifyInstance} from 'fastify';
import type {TelegramService} from './service.ts';

// Register on createApp's instance so the existing owner session/CSRF hook applies.
export function registerTelegramRoutes(app:FastifyInstance,service:TelegramService):void {
  app.get('/api/telegram',()=>service.status());
  app.post('/api/telegram/link',async(_request,reply)=>{
    try{return await service.link();}
    catch{return reply.code(409).send({error:'Не удалось создать ссылку. Проверьте настройку бота и отключите прежний чат.'});}
  });
  app.delete('/api/telegram',async(_request,reply)=>{
    await service.disconnect();return reply.code(204).send();
  });
}

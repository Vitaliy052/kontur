import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {instrumentSchema,type Bar} from '../../../../packages/contracts/src/market.ts';
import {minTrendMove,swing,trendDefaults} from '../../../../packages/contracts/src/formations.ts';
import type {FormationService} from '../market/formations/service.ts';

const thresholds=z.object({
  day:z.coerce.number().nonnegative().default(trendDefaults.day),
  quarter:z.coerce.number().nonnegative().default(trendDefaults.quarter),
  move:z.coerce.number().min(minTrendMove).default(trendDefaults.move),
  surge:z.enum(['0','1']).transform(value=>value==='1').default(trendDefaults.surge),
  min:z.coerce.number().int().min(swing.minAge).max(swing.maxAge).default(swing.minAge),
  max:z.coerce.number().int().min(swing.minAge).max(swing.maxAge).default(swing.maxAge),
  distance:z.coerce.number().min(.01).max(3).default(3),
  contacts:z.coerce.number().int().min(3).max(72).default(3),
  score:z.coerce.number().int().min(0).max(100).default(0),
}).strict().refine(f=>f.min<=f.max);
const query=z.object({
  ids:z.string().max(800).transform(raw=>raw.split(',')).pipe(z.array(instrumentSchema).min(1).max(9)
    .refine(ids=>new Set(ids).size===ids.length)),
  tail:z.literal('1').optional(),
}).strict();
export function registerFormationRoutes(app:FastifyInstance,service?:FormationService){
  const empty={ready:0,total:0,stale:0,failed:0,illiquid:0};
  app.get('/api/formations',async(req,reply)=>{
    const parsed=thresholds.safeParse(req.query);
    if(!parsed.success)return reply.code(400).send({error:'invalid trend thresholds'});
    return service?.list(Date.now(),parsed.data,parsed.data)??{
      enabled:false,asOf:Date.now(),localOnly:false,coverage:{binance:empty,bybit:empty},items:[],trends:[],
    };
  });
  app.get('/api/formations/bars',async(req,reply)=>{
    const parsed=query.safeParse(req.query);
    if(!parsed.success)return reply.code(400).send({error:'invalid instruments'});
    const bars:Record<string,Bar[]>={};
    for(const id of parsed.data.ids){
      const data=service?.bars(id);
      if(!data)continue;
      bars[id]=parsed.data.tail?data.slice(-3):data;
    }
    if(!Object.keys(bars).length)return reply.code(404).send({error:'unknown instrument'});
    return {bars};
  });
}

import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import type {Store} from '../storage/store.ts';
import {signalRetentionMs} from '../storage/store.ts';
import type {Engine} from '../market/engine.ts';
import type {InstrumentMetrics} from '../../../../packages/contracts/src/market.ts';
import {exchangeSchema,instrumentSchema,symbolQuerySchema} from '../../../../packages/contracts/src/market.ts';
import {drawingSchema} from '../../../../packages/contracts/src/drawings.ts';
import {ruleSchema,settingsSchema,workspaceSchema} from '../../../../packages/contracts/src/settings.ts';

const expectedVersion=z.number().int().positive();
const idParam=z.object({id:z.uuid()});
export function registerOwnerRoutes(app:FastifyInstance,store:Store,engine:Engine,instrumentMetrics?:(id:string)=>Promise<InstrumentMetrics>) {
  app.get('/api/ops',async()=>({sources:engine.sources,settingsVersion:engine.settings.version,...engine.metrics.snapshot()}));
  app.get('/api/settings',async()=>engine.settings);
  app.put('/api/settings',async (request,reply)=>{
    const body=z.object({expectedVersion,value:settingsSchema}).safeParse(request.body);
    if(!body.success) return reply.code(400).send({error:'Проверь поля настроек',issues:body.error.issues});
    const result=await engine.saveSettings(body.data.expectedVersion,body.data.value);
    if(!result) return reply.code(409).send({error:'Настройки изменены в другой вкладке',latest:await store.currentSettings()});
    return result;
  });
  app.get('/api/workspace',()=>store.workspace());
  app.put('/api/workspace',async (request,reply)=>{
    const body=z.object({expectedVersion,value:workspaceSchema}).safeParse(request.body);
    if(!body.success) return reply.code(400).send({error:'Некорректная раскладка'});
    const result=await store.updateWorkspace(body.data.expectedVersion,body.data.value);
    if(!result) return reply.code(409).send({error:'Раскладка изменена в другой вкладке',latest:await store.workspace()});
    engine.workspaceRevision=result.version;
    return result;
  });
  app.get('/api/instruments',async (request,reply)=>{
    const q=z.object({q:symbolQuerySchema.default('')}).safeParse(request.query);
    if(!q.success) return reply.code(400).send({error:'Некорректный тикер'});
    return store.listInstruments(q.data.q);
  });
  if(instrumentMetrics) app.get('/api/instrument-metrics',async(request,reply)=>{
    const q=z.object({instrumentId:instrumentSchema}).safeParse(request.query);
    if(!q.success) return reply.code(400).send({error:'Неизвестный инструмент'});
    return instrumentMetrics(q.data.instrumentId);
  });
  app.get('/api/signals',async (request,reply)=>{
    const q=z.object({exchange:exchangeSchema.optional(),symbol:symbolQuerySchema.optional(),rule:ruleSchema.optional(),
      from:z.coerce.number().int().nonnegative().optional(),to:z.coerce.number().int().nonnegative().optional(),
      limit:z.coerce.number().int().min(1).max(200).default(100),
      beforeSeq:z.coerce.number().int().positive().optional(),afterSeq:z.coerce.number().int().nonnegative().optional()}).safeParse(request.query);
    if(!q.success) return reply.code(400).send({error:'Некорректные фильтры'});
    const {exchange,symbol,rule,from,to,limit,beforeSeq,afterSeq}=q.data;
    const {rows}=await store.pool.query(`SELECT value FROM signals WHERE
      ($1::text IS NULL OR split_part(instrument_id,':',1)=$1) AND
      ($2::text IS NULL OR split_part(instrument_id,':',3)=$2) AND
      ($3::text IS NULL OR rule_id=$3) AND
      market_at>=$4 AND ($5::bigint IS NULL OR market_at<=$5) AND
      ($6::bigint IS NULL OR seq<$6) AND ($7::bigint IS NULL OR seq>$7)
      ORDER BY seq ${afterSeq===undefined?'DESC':'ASC'} LIMIT $8`,
      [exchange,symbol||undefined,rule,Math.max(from??0,Date.now()-signalRetentionMs),to,beforeSeq,afterSeq,limit]);
    return {signals:rows.map(x=>x.value),cursor:rows.at(-1)?.value.seq??null};
  });
  app.get('/api/signals/:id',async (request,reply)=>{
    const p=idParam.safeParse(request.params);
    if(!p.success) return reply.code(400).send({error:'Некорректный идентификатор'});
    const {rows:[row]}=await store.pool.query(`SELECT s.value,s.context,s.panel_context,v.value AS settings,p.value AS episode
      FROM signals s JOIN settings_versions v ON s.settings_version=v.version
      LEFT JOIN pump_episodes p ON p.id=s.id WHERE s.id=$1 AND s.market_at>=$2`,[p.data.id,Date.now()-signalRetentionMs]);
    if(!row) return reply.code(404).send({error:'Событие не найдено'});
    return {signal:row.value,context:row.context,panels:row.panel_context,settings:row.settings,episode:row.episode};
  });
  app.get('/api/drawings',async(request,reply)=>{
    const q=z.object({instrumentId:instrumentSchema}).safeParse(request.query);
    if(!q.success) return reply.code(400).send({error:'Неизвестный инструмент'});
    const {rows}=await store.pool.query('SELECT id,version,value FROM drawings WHERE instrument_id=$1 ORDER BY id',[q.data.instrumentId]);
    return rows;
  });
  app.post('/api/drawings',async(request,reply)=>{
    const body=z.object({instrumentId:instrumentSchema,value:drawingSchema}).safeParse(request.body);
    if(!body.success) return reply.code(400).send({error:'Проверь координаты'});
    const {rows:[row]}=await store.pool.query('INSERT INTO drawings VALUES($1,$2,1,$3) RETURNING id,version,value',
      [randomUUID(),body.data.instrumentId,body.data.value]);
    return reply.code(201).send(row);
  });
  app.patch('/api/drawings/:id',async(request,reply)=>{
    const p=idParam.safeParse(request.params);
    const b=z.object({expectedVersion,value:drawingSchema}).safeParse(request.body);
    if(!p.success||!b.success) return reply.code(400).send({error:'Некорректная разметка'});
    const {rows:[row]}=await store.pool.query('UPDATE drawings SET value=$3,version=version+1 WHERE id=$1 AND version=$2 RETURNING id,version,value',[p.data.id,b.data.expectedVersion,b.data.value]);
    return row??reply.code(409).send({error:'Разметка уже изменена'});
  });
  app.delete('/api/drawings/:id',async(request,reply)=>{
    const p=idParam.safeParse(request.params);
    const b=z.object({expectedVersion}).safeParse(request.body);
    if(!p.success||!b.success) return reply.code(400).send({error:'Некорректная разметка'});
    const result=await store.pool.query('DELETE FROM drawings WHERE id=$1 AND version=$2',[p.data.id,b.data.expectedVersion]);
    return result.rowCount?reply.code(204).send():reply.code(409).send({error:'Разметка уже изменена'});
  });
}

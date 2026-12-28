import {randomUUID} from 'node:crypto';
import type {AlertRecovery,Crossing} from './recovery.ts';
import type {Pool} from 'pg';
import {z} from 'zod';
import {decimalText,instrumentSchema} from '../../../../packages/contracts/src/market.ts';
import type {Trade,Exchange} from '../../../../packages/contracts/src/market.ts';
import type {PriceAlert,PriceAlertEvent,PriceAlertSnapshot} from '../../../../packages/contracts/src/price-alerts.ts';
import {Decimal} from '../market/decimal.ts';
export const priceAlertInput=z.object({instrumentId:instrumentSchema,price:decimalText.refine(v=>new Decimal(v).gt(0)),telegram:z.boolean().default(false)}).strict();
export const priceAlertPatch=z.object({price:decimalText.refine(v=>new Decimal(v).gt(0)).optional(),enabled:z.boolean().optional(),telegram:z.boolean().optional()}).strict();
const failure=(statusCode:number,message:string)=>Object.assign(new Error(message),{statusCode});
const lockAlertLimits='SELECT pg_advisory_xact_lock(38482059)';
type AlertRow={id:string;version:number;instrument_id:string;price:string;enabled:boolean;telegram:boolean;created_at:string;triggered_at:string|null};
type EventRow={id:string;seq:string;alert_id:string;instrument_id:string;level:string;price:string;direction:PriceAlertEvent['direction'];market_at:string;created_at:string};
const alertFrom=(r:AlertRow):PriceAlert=>({id:r.id,version:r.version,instrumentId:r.instrument_id,price:r.price,enabled:r.enabled,telegram:r.telegram,createdAt:Number(r.created_at),triggeredAt:r.triggered_at===null?null:Number(r.triggered_at)});
const eventFrom=(r:EventRow):PriceAlertEvent=>({id:r.id,seq:Number(r.seq),alertId:r.alert_id,instrumentId:r.instrument_id,level:r.level,price:r.price,direction:r.direction,marketAt:Number(r.market_at),createdAt:Number(r.created_at)});
export type TelegramDestination=string|{chatId:string;generation:number}|null;
type Baseline={price:Decimal;at:number;ids:Set<string>};
export class PriceAlertService {
 revision=0;
 private alerts=new Map<string,PriceAlert>();
 private active=new Map<string,PriceAlert[]>();
 private baselines=new Map<string,Baseline>();
 private unprimed=new Set<string>();
 private operations:Promise<unknown>=Promise.resolve();
 // Reserve crossings in trade order. A stalled database must not delay the
 // next journal entry, and concurrent SQL commits must not reorder event seq.
 private journals=Promise.resolve();
 private writes=Promise.resolve();
 // Reserve each crossed version until its original transaction is reconciled.
 // At most one reservation per active alert, never a queue of incoming trades.
 private reserved=new Set<string>();
 private retries=new Set<()=>Promise<void>>();
 private retrying=false;
 private retryAt=0;
 private retryDelay=1000;
 private pool:Pool;
 private readonly crossingPool:Pool;
 private callbacks:{event?:(event:PriceAlertEvent)=>void;change?:(alertId?:string)=>void};
 private telegramDestination:()=>TelegramDestination;
 private recovery?:AlertRecovery;
 constructor(pool:Pool,callbacks:{event?:(event:PriceAlertEvent)=>void;change?:(alertId?:string)=>void}={},
   telegramDestination:()=>TelegramDestination=()=>null,recovery?:AlertRecovery,crossingPool=pool){
  this.crossingPool=crossingPool;
  this.recovery=recovery;
  this.pool=pool;this.callbacks=callbacks;this.telegramDestination=telegramDestination;
 }
 // Ordinary trades share a short queue in arrival order. Only an edit and
 // subsequent operations for that instrument wait for its database round trip.
 private editing=new Map<string,Promise<void>>();
 private pendingOperations(){
  return this.editing.size?Promise.all([this.operations,...this.editing.values()]):this.operations;
 }
 private serial<T>(fn:()=>Promise<T>){
  const next=this.pendingOperations().then(fn);
  this.operations=next.catch(()=>{});
  return next;
 }
 private enqueue<T>(id:string,action:()=>Promise<T>,edit=false){
  const tail=this.editing.get(id);
  const next=(tail?Promise.all([tail,this.operations]):this.operations).then(action);
  if(edit||tail){
   const release=()=>{if(this.editing.get(id)===done)this.editing.delete(id);};
   const done=next.then(release,release);
   this.editing.set(id,done);
  }else this.operations=next.catch(()=>{});
  return next;
 }
 private writeInOrder(fn:()=>Promise<void>){
  const next=this.writes.then(fn);
  this.writes=next.catch(()=>{});
  return next;
 }
 private index(){
  this.active.clear();
  for(const a of this.alerts.values())if(a.enabled){const list=this.active.get(a.instrumentId)??[];list.push(a);this.active.set(a.instrumentId,list);}
  for(const list of this.active.values())list.sort((a,b)=>new Decimal(a.price).cmp(b.price));
  for(const id of this.baselines.keys())if(!this.active.has(id))this.baselines.delete(id);
  for(const id of this.unprimed)if(!this.alerts.get(id)?.enabled)this.unprimed.delete(id);
  this.revision++;
 }
 recover(){return this.serial(async()=>{
  await this.writes;
  const result=await this.pool.query<AlertRow>('SELECT * FROM price_alerts ORDER BY created_at,id LIMIT 1000');
  this.alerts=new Map(result.rows.map(r=>{const a=alertFrom(r);return [a.id,a];}));
  this.baselines.clear();this.unprimed.clear();this.index();
  if(!this.recovery)return;
  for(const record of await this.recovery.pending({interrupted:true})){
   if(!('levels' in record))continue;
   const key=record.levels[0].eventId;
   const batch=record.levels.flatMap(({id,version,eventId})=>{
    const alert=this.alerts.get(id);
    return alert?.enabled&&alert.version===version&&alert.instrumentId===record.trade.instrumentId
      ?[{alert,eventId}]:[];
   });
   // A previous COMMIT may already have succeeded. Never rearm a newer version.
   if(!batch.length){await this.recovery.remove(key);continue;}
   const binding=this.telegramDestination();
   const target=binding&&typeof binding==='object'&&binding.generation===record.generation?binding:null;
   await this.saveCrossing(record.trade,record.up,batch,record.now,target,key)
     .catch(error=>console.error('Повторная запись пересечения отложена',error));
  }
 });}
 get pendingCrossings(){return this.reserved.size;}
 async retryPending(now=Date.now()){
  if(this.retrying||!this.retries.size||now<this.retryAt)return;
  this.retrying=true;
  try{
   for(const retry of [...this.retries]){
    try{await this.writeInOrder(retry);}
    catch(error){
     // A failing batch must not head the queue forever.
     if(this.retries.delete(retry))this.retries.add(retry);
     throw error;
    }
   }
   this.retryDelay=1000;
  }catch(error){
   this.retryAt=Date.now()+this.retryDelay;
   this.retryDelay=Math.min(30000,this.retryDelay*2);
   throw error;
  }finally{this.retrying=false;}
 }
 drain(){return this.serial(async()=>{
  await this.writes;
  const results=await Promise.allSettled([...this.retries].map(retry=>this.writeInOrder(retry)));
  const failed=results.find(result=>result.status==='rejected');
  if(failed)throw failed.reason;
 });}
 async snapshot():Promise<PriceAlertSnapshot>{
  // A slow reader must not hold up crossings. Retry if an edit or crossing
  // committed during the read, including the gap between COMMIT and index().
  for(;;){
   await this.pendingOperations();
   await this.writes;
   const revision=this.revision;
   const result=await this.pool.query<EventRow>('SELECT * FROM price_alert_events ORDER BY seq DESC LIMIT 500');
   await this.pendingOperations();
   await this.writes;
   if(revision!==this.revision)continue;
   const events=result.rows.map(eventFrom).reverse();
   return {alerts:[...this.alerts.values()].map(a=>({...a})),events,cursor:events.at(-1)?.seq??0};
  }
 }
 instrumentIds(){return [...this.active.keys()];}
 watches(id:string){return this.active.has(id)||this.editing.has(id);}
 private edit<T>(instrument:string|undefined,action:()=>Promise<T>){
  return instrument?this.enqueue(instrument,action,true):this.serial(action);
 }
 create(input:z.input<typeof priceAlertInput>){return this.edit(input?.instrumentId,async()=>{
  const parsed=priceAlertInput.safeParse(input);if(!parsed.success)throw failure(400,'Некорректный уровень');const value=parsed.data;
  if(value.telegram&&!this.telegramDestination())throw failure(400,'Сначала подключи Telegram');
  const client=await this.pool.connect();let alert:PriceAlert;
  try {await client.query('BEGIN');await client.query(lockAlertLimits);
   const counts=await client.query('SELECT count(*)::int AS total,count(*) FILTER (WHERE enabled)::int AS active FROM price_alerts');
   if(counts.rows[0].total>=1000||counts.rows[0].active>=200)throw failure(409,'Достигнут лимит уровней (200 активных, 1000 всего)');
   const result=await client.query<AlertRow>('INSERT INTO price_alerts(id,instrument_id,price,telegram,created_at) VALUES($1,$2,$3,$4,$5) RETURNING *',[randomUUID(),value.instrumentId,value.price,value.telegram,Date.now()]);alert=alertFrom(result.rows[0]);await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  this.alerts.set(alert.id,alert);this.unprimed.add(alert.id);this.index();this.callbacks.change?.(alert.id);return {...alert};
 });}
 update(id:string,expectedVersion:number,patch:z.infer<typeof priceAlertPatch>){return this.edit(this.alerts.get(id)?.instrumentId,async()=>{
  if(this.reserved.has(id))throw failure(503,'Пересечение уровня ещё сохраняется');
  const parsed=priceAlertPatch.safeParse(patch);if(!parsed.success||!Number.isInteger(expectedVersion))throw failure(400,'Некорректный уровень');
  const value=parsed.data;if(value.telegram&&!this.telegramDestination())throw failure(400,'Сначала подключи Telegram');
  const client=await this.pool.connect();let alert:PriceAlert;
  try {await client.query('BEGIN');await client.query(lockAlertLimits);
   const old=await client.query<AlertRow>('SELECT * FROM price_alerts WHERE id=$1 FOR UPDATE',[id]);if(!old.rowCount)throw failure(404,'Уровень удалён');
   if(old.rows[0].version!==expectedVersion)throw failure(409,'Уровень изменён в другом окне');
   const nextEnabled=value.enabled??(value.price!==undefined?true:old.rows[0].enabled);
   if(nextEnabled&&!old.rows[0].enabled){const count=await client.query('SELECT count(*)::int AS n FROM price_alerts WHERE enabled');if(count.rows[0].n>=200)throw failure(409,'Достигнут лимит 200 активных уровней');}
   const restart=value.price!==undefined||value.enabled===true;
   const result=await client.query<AlertRow>('UPDATE price_alerts SET version=version+1,price=COALESCE($3,price),enabled=COALESCE($4,enabled),telegram=COALESCE($5,telegram),triggered_at=CASE WHEN $6 THEN NULL ELSE triggered_at END WHERE id=$1 AND version=$2 RETURNING *',[id,expectedVersion,value.price,nextEnabled,value.telegram,restart]);
   if(!result.rowCount)throw failure(409,'Уровень изменён в другом окне');
   alert=alertFrom(result.rows[0]);await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  this.alerts.set(id,alert);if(value.price!==undefined||value.enabled===true)this.unprimed.add(id);this.index();this.callbacks.change?.(id);return {...alert};
 });}
 remove(id:string,expectedVersion:number){return this.edit(this.alerts.get(id)?.instrumentId,async()=>{
  if(this.reserved.has(id))throw failure(503,'Пересечение уровня ещё сохраняется');
  const result=await this.pool.query('DELETE FROM price_alerts WHERE id=$1 AND version=$2 RETURNING id',[id,expectedVersion]);
  if(!result.rowCount)throw failure(409,'Уровень изменён или удалён');this.alerts.delete(id);this.index();this.callbacks.change?.(id);return {ok:true};
 });}
 reset(ids?:string[]|Exchange){
  // Place gaps behind earlier trades for the affected symbols only.
  const affected=Array.isArray(ids)?ids.filter(id=>this.watches(id)):
   [...new Set([...this.active.keys(),...this.editing.keys()])].filter(id=>!ids||id.startsWith(ids+':'));
  return Promise.all(affected.map(id=>this.enqueue(id,async()=>this.resetBaseline(id)))).then(()=>{});
 }
 private resetBaseline(id:string){
  const previous=this.baselines.get(id);
  if(previous)this.baselines.set(id,{...previous,price:new Decimal(NaN)});
 }
 observe(trade:Trade){return this.enqueue(trade.instrumentId,async()=>{
  const levels=this.active.get(trade.instrumentId);if(!levels?.length)return;
  if(trade.quality!=='complete'||trade.receivedAt-trade.eventAt>20_000){this.resetBaseline(trade.instrumentId);return;}
  let previous=this.baselines.get(trade.instrumentId);
  if(previous&&(trade.eventAt<previous.at||(trade.eventAt===previous.at&&previous.ids.has(trade.tradeId))))return;
  // Deduplication is bounded per market timestamp. On overflow, discard coverage
  // until the next timestamp rather than evict IDs and fabricate a crossing.
  if(previous&&trade.eventAt===previous.at&&previous.ids.size>=4096){previous.price=new Decimal(NaN);return;}
  const price=new Decimal(trade.price);
  if(!price.isFinite()||price.lte(0))return;
  const ids=previous?.at===trade.eventAt?previous.ids:new Set<string>();ids.add(trade.tradeId);
  this.baselines.set(trade.instrumentId,{price,at:trade.eventAt,ids});
  const fresh=new Set<string>();for(const a of levels)if(this.unprimed.delete(a.id))fresh.add(a.id);
  if(!previous||previous.price.isNaN()||previous.price.eq(price))return;
  const up=price.gt(previous.price);
  // Binary search the sorted level index: only crossed prices enter persistence.
  const lower=(value:Decimal,inclusive:boolean)=>{let l=0,r=levels.length;while(l<r){const m=(l+r)>>>1;const cmp=new Decimal(levels[m].price).cmp(value);if(cmp<0||(!inclusive&&cmp===0))l=m+1;else r=m;}return l;};
  const from=up?lower(previous.price,false):lower(price,true);
  const to=up?lower(price,false):lower(previous.price,true);
  const crossed=levels.slice(from,to).filter(a=>!fresh.has(a.id)&&!this.reserved.has(a.id));
  if(!crossed.length)return;
  // Freeze both the destination and event IDs before the first database wait.
  // An ambiguous COMMIT can then be reconciled without firing an alert twice.
  const binding=crossed.some(a=>a.telegram)?this.telegramDestination():null;
  const target=typeof binding==='object'&&binding!==null?{...binding}:binding;
  const batch=crossed.map(alert=>({alert,eventId:randomUUID()}));
  // Return the completion to the caller without making later trades wait.
  return {saved:this.saveCrossing(trade,up,batch,Date.now(),target)};
 }).then(result=>result?.saved);}
 private saveCrossing(trade:Crossing['trade'],up:boolean,batch:{alert:PriceAlert;eventId:string}[],
   now:number,target:TelegramDestination,savedKey?:string){
  const persist=async()=>{
   const client=await this.crossingPool.connect();
   let discard=false;
   const updates=new Map<string,PriceAlert|undefined>();
   const events:PriceAlertEvent[]=[];
   try {
    await client.query('BEGIN');
    let destination=typeof target==='string'?target:null;
    let generation=0;
    if(target&&typeof target==='object'){
     const current=await client.query('SELECT chat_id,generation FROM telegram_integration WHERE singleton=true FOR SHARE');
     const row=current.rows[0];
     if(row?.chat_id===target.chatId&&Number(row.generation)===target.generation){destination=target.chatId;generation=target.generation;}
    }
    for(const {alert,eventId} of batch){
     const fired=await client.query<AlertRow>('UPDATE price_alerts SET enabled=false,version=version+1,triggered_at=$3 WHERE id=$1 AND version=$2 AND enabled RETURNING *',[alert.id,alert.version,now]);
     if(!fired.rowCount){
      const latest=await client.query<AlertRow>('SELECT * FROM price_alerts WHERE id=$1',[alert.id]);
      updates.set(alert.id,latest.rowCount?alertFrom(latest.rows[0]):undefined);
      const prior=await client.query<EventRow>('SELECT * FROM price_alert_events WHERE id=$1',[eventId]);
      if(prior.rowCount)events.push(eventFrom(prior.rows[0]));
      continue;
     }
     const chat=alert.telegram?destination:null;
     const saved=await client.query<EventRow>(`INSERT INTO price_alert_events
      (id,alert_id,instrument_id,level,price,direction,market_at,created_at,telegram_chat_id,telegram_status,telegram_generation)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [eventId,alert.id,trade.instrumentId,alert.price,trade.price,up?'up':'down',trade.eventAt,now,chat,chat?'pending':'skipped',chat?generation:0]);
     updates.set(alert.id,alertFrom(fired.rows[0]));
     events.push(eventFrom(saved.rows[0]));
    }
    await client.query('COMMIT');
    return {updates,events};
   }catch(error){await client.query('ROLLBACK').catch(()=>{discard=true;});throw error;}
   finally{client.release(discard);}
  };
  const finish=async({updates,events}:Awaited<ReturnType<typeof persist>>)=>{
   this.retries.delete(retry);
   for(const [id,updated] of updates){
    this.reserved.delete(id);
    if(updated)this.alerts.set(id,updated);else this.alerts.delete(id);
    if(updated?.enabled)this.unprimed.add(id);
   }
   this.index();
   if(savedKey)await this.recovery?.remove(savedKey);
   for(const event of events){
    try{this.callbacks.event?.(event);}
    catch(error){console.error('Не удалось опубликовать ценовое событие',error);}
    try{this.callbacks.change?.(event.alertId);}
    catch(error){console.error('Не удалось обновить состояние уровня',error);}
   }
  };
  const retry=async()=>{
   if(!this.retries.has(retry))return;
   await journal();
   await finish(await persist());
  };
  // Journal a crossing once, before waiting for a connection or a row lock.
  // A stale journal is reconciled by alert version and the same event IDs.
  const journal=async()=>{
   if(!this.recovery||savedKey)return;
   const key=batch[0].eventId;
   const {instrumentId,price,eventAt}=trade;
   const stored=await this.recovery.save(key,{trade:{instrumentId,price,eventAt},up,now,
     generation:target&&typeof target==='object'?target.generation:null,
     levels:batch.map(({alert,eventId})=>({id:alert.id,version:alert.version,eventId}))});
   if(stored)savedKey=key;
  };
  for(const {alert} of batch)this.reserved.add(alert.id);
  const staged=this.journals.then(journal);
  this.journals=staged.catch(()=>{});
  return this.writeInOrder(async()=>{
   await staged;
   const result=await persist().catch(async()=>{
    await journal();
    return persist();
   }).catch(error=>{
    this.retries.add(retry);
    throw error;
   });
   await finish(result);
  });
 }
}

import {createHash,randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {Pool} from 'pg';
import type {AlertRecovery} from '../price-alerts/recovery.ts';
import type {TelegramStatus} from '../../../../packages/contracts/src/price-alerts.ts';

type Update={update_id:number;message?:{text?:string;chat:{id:number;type:string;first_name?:string;username?:string}}};
type BotResult<T>={ok:boolean;result:T;error_code?:number;parameters?:{retry_after?:number}};
class BotError extends Error {
  readonly code:number;
  readonly retryAfter:number;
  constructor(code:number,retryAfter=0){super(code===403?'Бот заблокирован. Разблокируйте его в Telegram.':
    code===401?'Проверьте токен Telegram-бота на сервере.':code===409?'Бот уже используется другим getUpdates или webhook.':
    code===429?'Telegram ограничил отправку. Повтор запланирован.':'Telegram временно недоступен.');this.code=code;this.retryAfter=retryAfter;}
}
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const maxAttempts=5;

/** A single leader owns this worker, alongside the market engine's advisory lock. */
export class TelegramService {
  private readonly request:typeof fetch;
  private readonly now:()=>number;
  private readonly token:string|undefined;
  private chat:string|null=null;
  private generation=0;
  private label:string|undefined;
  private username:string|undefined;
  private offset=0;
  private pollError:string|undefined;
  private deliveryError:string|undefined;
  private counts:{at:number;pending:number;failed:number}|undefined;
  private serial:Promise<unknown>=Promise.resolve();
  private running=false;
  private idle?:AbortController;
  // Called after the event transaction commits. The periodic check also recovers
  // pending deliveries from a previous process or a missed wakeup.
  notifyDelivery(){this.idle?.abort();}
  private readonly pool:Pool;
  private recovery?:AlertRecovery;
  constructor(pool:Pool,token:string|undefined,options?:{fetch?:typeof fetch;now?:()=>number;recovery?:AlertRecovery}) {
    this.recovery=options?.recovery;
    this.pool=pool;
    this.token=token?.trim()||undefined;this.request=options?.fetch??fetch;this.now=options?.now??Date.now;
  }
  private exclusive<T>(work:()=>Promise<T>):Promise<T> {
    const next=this.serial.then(work,work);this.serial=next.catch(()=>{});return next;
  }
  async initialize():Promise<void> {
    await this.exclusive(async()=>{
      const client=await this.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('INSERT INTO telegram_integration(singleton) VALUES(true) ON CONFLICT DO NOTHING');
        const {rows:[row]}=await client.query('SELECT * FROM telegram_integration WHERE singleton=true FOR UPDATE');
        const fingerprint=this.token?digest(this.token):null;
        if(row.token_fingerprint!==fingerprint) {
          await client.query("UPDATE price_alert_events SET telegram_status='skipped',telegram_error='Подключение Telegram изменено' WHERE telegram_status='pending'");
          await client.query(`UPDATE telegram_integration SET token_fingerprint=$1,generation=generation+1,bot_username=NULL,chat_id=NULL,chat_label=NULL,
            pair_hash=NULL,pair_expires_at=NULL,update_offset=0,error=NULL WHERE singleton=true`,[fingerprint]);
          this.generation=Number(row.generation)+1;
          this.chat=null;this.label=undefined;this.username=undefined;this.offset=0;
        }else {
          this.chat=row.chat_id;this.label=row.chat_label??undefined;this.username=row.bot_username??undefined;
          this.generation=Number(row.generation);this.offset=Number(row.update_offset);this.deliveryError=row.error??undefined;
        }
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    });
    if(this.recovery){
      for(const record of await this.recovery.pending({interrupted:true})){
        if(!('levels' in record))this.receipts.push({...record,saved:true});
      }
      try{while(this.receipts.length)await this.confirmDelivery();}
      catch{this.deliveryError='Сохранение подтверждения Telegram отложено.';}
    }
    if(this.token)try{await this.identify();}catch{this.pollError='Не удалось проверить Telegram-бота. Проверьте токен и соединение.';}
  }
  destination():string|null {return this.token?this.chat:null;}
  destinationBinding():{chatId:string;generation:number}|null {
    const chatId=this.destination();return chatId?{chatId,generation:this.generation}:null;
  }
  async status():Promise<TelegramStatus> {
    if(!this.counts||this.now()-this.counts.at>=1000) {
      const {rows:[row]}=await this.pool.query(`SELECT count(*) FILTER(WHERE telegram_status='pending') AS pending,
        count(*) FILTER(WHERE telegram_status='failed') AS failed FROM price_alert_events WHERE telegram_status IN ('pending','failed')`);
      this.counts={at:this.now(),pending:Number(row.pending),failed:Number(row.failed)};
    }
    return {configured:Boolean(this.token),connected:Boolean(this.destination()),botUsername:this.username,
      chatLabel:this.label,error:this.deliveryError??this.pollError,pending:this.counts.pending,failed:this.counts.failed};
  }
  private async api<T>(method:string,body:Record<string,unknown>,stop?:AbortSignal,timeout=10_000):Promise<T> {
    if(!this.token)throw new BotError(401);
    try {
      const signal=stop?AbortSignal.any([stop,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout);
      const response=await this.request(`https://api.telegram.org/bot${this.token}/${method}`,{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal});
      const data=await response.json() as BotResult<T>;
      if(!data.ok)throw new BotError(data.error_code??response.status,Math.min(86400,Math.max(0,Number(data.parameters?.retry_after)||0)));
      return data.result;
    }catch(error){
      // Fetch errors can include the secret URL. Never return their message or cause.
      if(error instanceof BotError)throw error;
      throw new BotError(0);
    }
  }
  private async identify(stop?:AbortSignal):Promise<void> {
    const me=await this.api<{username?:string}>('getMe',{},stop);
    if(!me.username||!/^\w{5,32}$/.test(me.username))throw new BotError(0);
    this.username=me.username;this.pollError=undefined;
    await this.pool.query('UPDATE telegram_integration SET bot_username=$1 WHERE singleton=true',[this.username]);
  }
  async link():Promise<{url:string;expiresAt:number}> {
    return this.exclusive(async()=>{
      if(!this.token)throw Error('Telegram не настроен. Укажите TELEGRAM_BOT_TOKEN на сервере.');
      if(this.chat)throw Error('Сначала отключите текущий Telegram-чат.');
      if(!this.username)await this.identify();
      const code=randomBytes(24).toString('base64url'),expiresAt=this.now()+600_000;
      await this.pool.query('UPDATE telegram_integration SET pair_hash=$1,pair_expires_at=$2 WHERE singleton=true',[digest(code),expiresAt]);
      return {url:`https://t.me/${this.username}?start=${code}`,expiresAt};
    });
  }
  async disconnect():Promise<void> {
    await this.exclusive(async()=>{
      const client=await this.pool.connect();
      try {
        await client.query('BEGIN');
        // Event insertion uses the same row lock. Cancel only after every event
        // that captured this binding has committed, including a same-chat rebind.
        await client.query('SELECT chat_id FROM telegram_integration WHERE singleton=true FOR UPDATE');
        await client.query("UPDATE price_alert_events SET telegram_status='skipped',telegram_error='Telegram отключён' WHERE telegram_status='pending'");
        const {rows:[binding]}=await client.query(`UPDATE telegram_integration SET generation=generation+1,chat_id=NULL,chat_label=NULL,pair_hash=NULL,pair_expires_at=NULL,error=NULL WHERE singleton=true RETURNING generation`);
        await client.query('COMMIT');this.generation=Number(binding.generation);this.chat=null;this.label=undefined;this.deliveryError=undefined;this.counts=undefined;
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    });
  }
  private async accept(update:Update):Promise<void> {
    if(!Number.isSafeInteger(update.update_id)||update.update_id<this.offset)return;
    await this.exclusive(async()=>{
      const message=update.message,code=message?.text?.match(/^\/start(?:@\w+)? ([A-Za-z0-9_-]{32})$/)?.[1];
      const client=await this.pool.connect();let binding:Record<string,unknown>|undefined;
      try {
        await client.query('BEGIN');
        if(code&&message?.chat.type==='private'&&Number.isSafeInteger(message.chat.id)&&message.chat.id>0) {
          const label=(message.chat.first_name??message.chat.username??'Личный чат').slice(0,120);
          const {rows}=await client.query(`UPDATE telegram_integration SET chat_id=$1,chat_label=$2,pair_hash=NULL,pair_expires_at=NULL,error=NULL
            WHERE singleton=true AND chat_id IS NULL AND pair_hash=$3 AND pair_expires_at>$4 RETURNING chat_id,chat_label`,
          [String(message.chat.id),label,digest(code),this.now()]);binding=rows[0];
        }
        await client.query('UPDATE telegram_integration SET update_offset=$1 WHERE singleton=true',[update.update_id+1]);
        await client.query('COMMIT');this.offset=update.update_id+1;
        if(binding){this.chat=String(binding.chat_id);this.label=String(binding.chat_label);this.deliveryError=undefined;}
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    });
  }
  private async poll(stop:AbortSignal):Promise<void> {
    while(!stop.aborted) {
      try {
        if(!this.username)await this.identify(stop);
        const updates=await this.api<Update[]>('getUpdates',{offset:this.offset,timeout:25,limit:50,allowed_updates:['message']},stop,30_000);
        for(const update of updates.slice(0,50)){if(stop.aborted)break;await this.accept(update);}
        this.pollError=undefined;
        await delay(50,undefined,{signal:stop}).catch(()=>{});
      }catch(error){
        if(stop.aborted)break;
        this.pollError=error instanceof BotError?error.message:'Не удалось обработать Telegram. Повтор запланирован.';
        await delay(5000,undefined,{signal:stop}).catch(()=>{});
      }
    }
  }
  // A positive Bot API response ends the network attempt. Until the receipt
  // is durable the sender retries only this write, never sendMessage.
  private receipts:{id:string;at:number;saved?:boolean;legacy?:boolean}[]=[];
  private async confirmDelivery(){
    const receipt=this.receipts[0];
    if(!receipt)return;
    // A confirmed network send must survive a restart during a blocked UPDATE.
    if(this.recovery&&!receipt.saved)receipt.saved=await this.recovery.save(receipt.id,{id:receipt.id,at:receipt.at});
    await this.pool.query(`UPDATE price_alert_events SET telegram_status='sent',telegram_sent_at=$2,telegram_error=NULL
      WHERE id=$1 AND telegram_status='pending'`,[receipt.id,receipt.at]).catch(async error=>{
        if(this.recovery&&!receipt.saved)receipt.saved=await this.recovery.save(receipt.id,{id:receipt.id,at:receipt.at});
        throw error;
      });
    if(receipt.saved)await this.recovery?.remove(receipt.id,!receipt.legacy);
    this.receipts.shift();
    this.counts=undefined;
    this.deliveryError=undefined;
    // Housekeeping must never block the next delivery or change its status.
    await this.pool.query('UPDATE telegram_integration SET error=NULL WHERE singleton=true')
      .catch(()=>{this.deliveryError='Не удалось очистить предыдущую ошибку Telegram.';});
  }
  private async sendNext(stop:AbortSignal) {
    return this.exclusive(async()=>{
      if(stop.aborted)return;
      if(this.receipts.length){await this.confirmDelivery();return true;}
      await this.pool.query(`UPDATE price_alert_events SET telegram_status='skipped',telegram_error='Подключение Telegram изменено'
        WHERE telegram_status='pending' AND (telegram_chat_id IS NULL OR telegram_chat_id IS DISTINCT FROM $1 OR telegram_generation<>$2)`,[this.chat,this.generation]);
      if(!this.chat)return;
      const exhausted=await this.pool.query(`UPDATE price_alert_events SET telegram_status='failed',telegram_error='Лимит попыток Telegram исчерпан'
        WHERE telegram_status='pending' AND telegram_attempts>=$1 AND telegram_next_at<=$2`,[maxAttempts,this.now()]);
      if(exhausted.rowCount)this.counts=undefined;
      if(stop.aborted)return;
      const {rows:[row]}=await this.pool.query(`UPDATE price_alert_events SET telegram_attempts=telegram_attempts+1,telegram_next_at=$2
        WHERE seq=(SELECT seq FROM price_alert_events WHERE telegram_status='pending' AND telegram_chat_id=$1
          AND telegram_generation=$4 AND telegram_next_at<=$3 AND telegram_attempts<5 ORDER BY seq LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`,[this.chat,this.now()+60_000,this.now(),this.generation]);
      if(!row)return;
      if(stop.aborted){
        // No network call was made. Release only this delivery lease, even
        // when it would have consumed the last allowed attempt.
        await this.pool.query(`UPDATE price_alert_events SET telegram_attempts=telegram_attempts-1,telegram_next_at=0
          WHERE id=$1 AND telegram_status='pending' AND telegram_attempts=$2 AND telegram_next_at=$3`,
          [row.id,row.telegram_attempts,row.telegram_next_at]);
        return;
      }
      try {
        const [exchange,,symbol]=String(row.instrument_id).split(':');
        const text=`${symbol} · ${exchange}\nСигнальный уровень: ${row.level}\nЦена: ${row.price} ${row.direction==='up'?'↑':'↓'}\n${new Date(Number(row.market_at)).toISOString()}\nСобытие: ${row.id}`;
        // Once dispatched, keep the 10 s API timeout but let a normal stop
        // collect the reply. Aborting here could duplicate a delivered message.
        await this.api('sendMessage',{chat_id:row.telegram_chat_id,text});
      }catch(error){
        const failure=error instanceof BotError?error:new BotError(0);
        const permanent=[400,401,403,404].includes(failure.code)||row.telegram_attempts>=maxAttempts;
        const next=this.now()+Math.max(failure.retryAfter*1000,Math.min(300_000,1000*2**row.telegram_attempts));
        await this.pool.query(`UPDATE price_alert_events SET telegram_status=$2,telegram_next_at=$3,telegram_error=$4 WHERE id=$1 AND telegram_status='pending'`,
          [row.id,permanent?'failed':'pending',next,failure.message]);
        this.deliveryError=failure.message;
        await this.pool.query('UPDATE telegram_integration SET error=$1 WHERE singleton=true',[failure.message]);
        this.counts=undefined;
        return true;
      }
      this.receipts.push({id:row.id,at:this.now()});
      await this.confirmDelivery();
      return true;
    });
  }
  private async sender(stop:AbortSignal):Promise<void> {
    let pause=500;
    while(!stop.aborted) {
      // Arm before querying so an insertion during the query cannot be lost.
      const idle=this.idle=new AbortController();
      let processed=false;
      try {processed=!!await this.sendNext(stop);}
      catch{this.deliveryError='Очередь Telegram временно недоступна. Повтор запланирован.';}
      // Preserve the pacing of actual deliveries even when new events arrive.
      const signal=processed?stop:AbortSignal.any([stop,idle.signal]);
      await delay(processed?250:pause,undefined,{signal}).catch(()=>{});
      this.idle=undefined;
      pause=processed||idle.signal.aborted?500:Math.min(5000,pause*2);
    }
  }
  async start(signal:AbortSignal):Promise<void> {
    if(!this.token||signal.aborted||this.running)return;
    this.running=true;
    try{await Promise.all([this.poll(signal),this.sender(signal)]);}finally{this.running=false;}
  }
}

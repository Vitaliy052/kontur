import {createCipheriv,createDecipheriv,createHmac,randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {Pool} from 'pg';
import {z} from 'zod';
import type {JournalAccount,JournalCredentials,JournalSnapshot} from '../../../../packages/contracts/src/journal.ts';
import {errorText,JournalError} from './client.ts';
import {fetchHistory} from './history.ts';
import {groupTrades,type JournalEvent} from './trades.ts';

const token=z.string().regex(/^[!-~]{8,256}$/);
const credentials=z.strictObject({
  exchange:z.enum(['binance','bybit','okx']),name:z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u),
  apiKey:token,secret:token,passphrase:z.string().regex(/^[ -~]{1,128}$/).optional(),
}).refine(k=>(k.exchange==='okx')===(k.passphrase!==undefined)&&
  ![k.apiKey,k.secret,k.passphrase].some(value=>value&&k.name.includes(value)));
const accountPath='/api/journal/accounts';
const unavailable='Для подключения счёта настройте JOURNAL_ENCRYPTION_KEY на сервере.';
const interval=300_000;

function encrypt(key:Buffer,id:string,input:JournalCredentials) {
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(id));
  const body=Buffer.concat([cipher.update(JSON.stringify(input)),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64');
}
function decrypt(key:Buffer,id:string,encrypted:string) {
  try {
    const bytes=Buffer.from(encrypted,'base64');
    const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(12,28));
    const data=Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]);
    return credentials.parse(JSON.parse(data.toString()));
  } catch {throw new JournalError('Не удалось расшифровать ключ. Проверьте JOURNAL_ENCRYPTION_KEY.');}
}

// A sync advances the cursor and adds new events in a single atomic statement.
// A concurrent DELETE leaves no account to update, so no fills are inserted.
const insertEvents=`
  INSERT INTO journal_events(account_id,event_id,value)
  SELECT changed.id,event->>'id',event FROM changed CROSS JOIN jsonb_array_elements($1::jsonb) AS event
  ON CONFLICT DO NOTHING`;

export function registerJournalRoutes(app:FastifyInstance,pool:Pool,encoded?:string,request?:typeof fetch) {
  const key=encoded&&/^[A-Za-z0-9+/]{43}=$/.test(encoded)?Buffer.from(encoded,'base64'):null;
  const syncing=new Map<string,AbortController>();
  const stop=new AbortController();
  const snapshot=async():Promise<JournalSnapshot>=>{
    const result:JournalSnapshot={configured:!!key,accounts:[],trades:[]};
    const {rows}=await pool.query<JournalAccount&{events:JournalEvent[]}>(`
      SELECT a.id,a.name,a.exchange,a.synced_at::float8 AS "lastSyncAt",a.error,
        COALESCE(jsonb_agg(e.value) FILTER (WHERE e.account_id IS NOT NULL),'[]') AS events
      FROM journal_accounts a LEFT JOIN journal_events e ON a.id=e.account_id
      GROUP BY a.id ORDER BY a.name,a.id`);
    for(const {events,...account} of rows) {
      const {incomplete,trades}=groupTrades(account,events);
      if(incomplete&&!account.error) account.error='История неполная. Не все исполнения или платежи удалось связать с позицией.';
      result.accounts.push(account);
      for(const trade of trades) result.trades.push(trade);
    }
    result.trades.sort((a,b)=>b.openedAt-a.openedAt);
    return result;
  };

  async function sync(id:string) {
    if(!key||syncing.has(id)||stop.signal.aborted) return;
    const controller=new AbortController();
    syncing.set(id,controller);
    try {
      const {rows:[account]}=await pool.query('SELECT credentials,synced_at FROM journal_accounts WHERE id=$1',[id]);
      if(!account||controller.signal.aborted) return;
      const signal=AbortSignal.any([controller.signal,stop.signal,AbortSignal.timeout(120_000)]);
      const until=Date.now();
      let events:JournalEvent[];
      try {
        events=await fetchHistory(decrypt(key,id,account.credentials),Number(account.synced_at),until,signal,request);
      } catch(error) {
        if(!controller.signal.aborted&&!stop.signal.aborted)
          await pool.query('UPDATE journal_accounts SET error=$2 WHERE id=$1',[id,errorText(error)]);
        return;
      }
      if(!signal.aborted) await pool.query(`
        WITH changed AS (UPDATE journal_accounts SET synced_at=$3,error=NULL WHERE id=$2 RETURNING id)
        `+insertEvents,[JSON.stringify(events),id,until]);
    } finally {syncing.delete(id);}
  }

  app.get('/api/journal',snapshot);
  app.post(accountPath,{bodyLimit:4096,errorHandler:(error:Error&{statusCode?:number},req,reply)=>{
    if(error.statusCode===400) return reply.code(400).send({error:'Некорректный запрос подключения.'});
    throw error;
  }},async(req,reply)=>{
    if(!key) return reply.code(503).send({error:unavailable});
    const parsed=credentials.safeParse(req.body);
    if(!parsed.success) return reply.code(400).send({error:'Проверьте название счёта и данные ключа.'});
    const input=parsed.data,id=randomUUID(),until=Date.now();
    const fingerprint=createHmac('sha256',key).update(input.exchange+':'+input.apiKey).digest('hex');
    let events:JournalEvent[];
    try {
      events=await fetchHistory(input,null,until,AbortSignal.any([stop.signal,AbortSignal.timeout(120_000)]),request);
    } catch(error) {return reply.code(422).send({error:errorText(error)});}
    try {
      await pool.query(`
        WITH changed AS (INSERT INTO journal_accounts(id,name,exchange,fingerprint,credentials,synced_at)
          VALUES ($2,$3,$4,$5,$6,$7) RETURNING id)
        `+insertEvents,[JSON.stringify(events),id,input.name,input.exchange,fingerprint,encrypt(key,id,input),until]);
    } catch(error) {
      if((error as {code?:string}).code==='23505') return reply.code(409).send({error:'Этот ключ уже подключён.'});
      throw error;
    }
    return snapshot();
  });
  app.post<{Params:{id:string}}>(accountPath+'/:id/sync',async(req,reply)=>{
    if(!key) return reply.code(503).send({error:unavailable});
    if(!z.uuid().safeParse(req.params.id).success) return reply.code(400).send({error:'Неверный счёт.'});
    if(syncing.has(req.params.id)) return reply.code(409).send({error:'Счёт уже обновляется.'});
    await sync(req.params.id);
    return snapshot();
  });
  app.delete<{Params:{id:string}}>(accountPath+'/:id',async(req,reply)=>{
    const {id}=req.params;
    if(!z.uuid().safeParse(id).success) return reply.code(400).send({error:'Неверный счёт.'});
    syncing.get(id)?.abort();
    await pool.query('DELETE FROM journal_accounts WHERE id=$1',[id]);
    return snapshot();
  });

  if(!key) return;
  let work:Promise<void>|undefined;
  const refresh=async()=>{
    const {rows}=await pool.query('SELECT id FROM journal_accounts ORDER BY synced_at');
    for(const row of rows) await sync(row.id);
  };
  const timer=setInterval(()=>{
    if(!work) work=refresh().catch(()=>app.log.warn('Не удалось обновить дневник')).finally(()=>{work=undefined;});
  },interval);
  timer.unref();
  app.addHook('onClose',async()=>{clearInterval(timer);stop.abort();await work;});
}

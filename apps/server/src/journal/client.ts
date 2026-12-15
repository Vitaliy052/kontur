import {createHmac} from 'node:crypto';
import {parse,isLosslessNumber} from 'lossless-json';
import {z} from 'zod';
import type {JournalCredentials} from '../../../../packages/contracts/src/journal.ts';

// Only explicitly safe messages may cross the HTTP or logging boundary.
export class JournalError extends Error {}
export function errorText(error:unknown) {
  return error instanceof JournalError?error.message:'Биржа не подтвердила доступ к истории. Проверьте ключ, IP-адрес и права чтения.';
}

const binancePermissions=z.strictObject({
  ipRestrict:z.boolean().optional(),createTime:z.number().optional(),tradingAuthorityExpirationTime:z.number().optional(),
  enableReading:z.literal(true),enableFixReadOnly:z.boolean().optional(),
  enableWithdrawals:z.literal(false),enableInternalTransfer:z.literal(false),enableMargin:z.literal(false),
  enableFutures:z.literal(false),permitsUniversalTransfer:z.literal(false),enableVanillaOptions:z.literal(false),
  enableFixApiTrade:z.literal(false),enableSpotAndMarginTrading:z.literal(false),enablePortfolioMarginTrading:z.literal(false),
});
// Bybit's Order and Position scopes are also used for reading execution history.
// The numeric readOnly flag is mandatory independently of these scopes.
const bybitPermissions=z.object({
  readOnly:z.literal(1),permissions:z.record(z.string(),z.array(z.string())).refine(p=>
    Object.entries(p).every(([scope,items])=>items.length===0||
      (scope==='ContractTrade'&&items.every(v=>v==='Order'||v==='Position'))||
      (scope==='Derivatives'&&items.every(v=>v==='DerivativesTrade')))),
});

type Params=Record<string,string|number>;
export function journalClient(keys:JournalCredentials,signal:AbortSignal,request:typeof fetch=fetch) {
  const {exchange,apiKey,secret}=keys;
  async function get(path:string,params:Params={},publicOnly=false) {
    const timestamp=String(Date.now()),query=new URLSearchParams();
    for(const [k,v] of Object.entries(params)) query.append(k,String(v));
    const signature=createHmac('sha256',secret);
    const headers:Record<string,string>={};
    let origin:string;
    if(exchange==='binance') {
      origin=path.startsWith('/sapi/')?'https://api.binance.com':'https://fapi.binance.com';
      headers['X-MBX-APIKEY']=apiKey;
      query.append('timestamp',timestamp);
      query.append('signature',signature.update(query.toString()).digest('hex'));
    } else if(exchange==='bybit') {
      origin='https://api.bybit.com';
      headers['X-BAPI-API-KEY']=apiKey;
      headers['X-BAPI-TIMESTAMP']=timestamp;
      headers['X-BAPI-RECV-WINDOW']='5000';
      headers['X-BAPI-SIGN']=signature.update(timestamp+apiKey+'5000'+query.toString()).digest('hex');
    } else {
      origin='https://www.okx.com';
      if(!publicOnly) {
        const iso=new Date(+timestamp).toISOString();
        headers['OK-ACCESS-KEY']=apiKey;
        headers['OK-ACCESS-TIMESTAMP']=iso;
        headers['OK-ACCESS-PASSPHRASE']=keys.passphrase!;
        headers['OK-ACCESS-SIGN']=signature.update(iso+'GET'+path+(query.size?'?'+query:'')).digest('base64');
      }
    }
    const response=await request(origin+path+(query.size?'?'+query:''),{
      method:'GET',headers,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(12_000)]),
    });
    if(!response.ok) throw Error();
    const raw=await response.text();
    if(exchange==='binance') return parse(raw,(k,v)=>isLosslessNumber(v)
      ?(['id','tranId'].includes(k)?v.value:Number(v.value)):v);
    const body:unknown=JSON.parse(raw);
    if(exchange==='bybit') return z.object({retCode:z.literal(0),result:z.object({}).passthrough()}).parse(body).result;
    return z.object({code:z.literal('0'),data:z.array(z.unknown())}).parse(body).data;
  }
  async function verify() {
    const valid=exchange==='binance'?binancePermissions.safeParse(await get('/sapi/v1/account/apiRestrictions')).success
      :exchange==='bybit'?bybitPermissions.safeParse(await get('/v5/user/query-api')).success
      :z.tuple([z.object({perm:z.literal('read_only')})]).safeParse(await get('/api/v5/account/config')).success;
    if(!valid) throw new JournalError('Нужен ключ только для чтения истории. Отключите торговлю, переводы и вывод средств.');
  }
  return {verify,get};
}
export type JournalGet=ReturnType<typeof journalClient>['get'];

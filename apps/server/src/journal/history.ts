import {z} from 'zod';
import {decimalText,signedDecimalText,symbolSchema,timeSchema} from '../../../../packages/contracts/src/market.ts';
import type {JournalCredentials} from '../../../../packages/contracts/src/journal.ts';
import {Decimal} from '../market/decimal.ts';
import {journalClient,JournalError,type JournalGet} from './client.ts';
import type {JournalEvent} from './trades.ts';

const day=86_400_000;
const positive=decimalText.refine(n=>Number(n)>0);
const identifier=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const millis=z.string().regex(/^\d+$/).transform(Number).pipe(timeSchema);
const pagesError='Слишком много исполнений в ответе биржи. Синхронизация не завершена.';
function checkFee(asset:string|undefined,fee:string) {
  if(asset&&asset!=='USDT'&&Number(fee)!==0)
    throw new JournalError('В истории есть комиссии в другой валюте. Поддерживаются только комиссии в USDT.');
}

const income=z.object({symbol:z.string(),incomeType:z.string(),time:timeSchema,tranId:identifier,
  income:signedDecimalText,asset:z.string()});
const binanceFill=z.object({id:identifier,time:timeSchema,side:z.enum(['BUY','SELL']),qty:positive,price:positive,
  positionSide:z.enum(['BOTH','LONG','SHORT']),realizedPnl:signedDecimalText,commission:signedDecimalText,commissionAsset:z.string()});
async function binance(get:JournalGet,startTime:number,endTime:number,events:JournalEvent[]) {
  // Binance requires a symbol for userTrades. Discover active pairs from the account ledger.
  const symbols=new Set<string>();
  for(let page=1;;page++) {
    if(page>100) throw new JournalError(pagesError);
    const rows=z.array(income).parse(await get('/fapi/v1/income',{startTime,endTime,page,limit:1000}));
    for(const row of rows) {
      if(!row.symbol.endsWith('USDT')) continue;
      const symbol=symbolSchema.parse(row.symbol);
      symbols.add(symbol);
      if(row.incomeType==='FUNDING_FEE') {
        checkFee(row.asset,row.income);
        events.push({symbol,id:symbol+':funding:'+row.tranId,at:row.time,funding:row.income});
      }
    }
    if(rows.length<1000) break;
  }
  async function trades(symbol:string,startTime:number,endTime:number):Promise<void> {
    const rows=z.array(binanceFill).parse(await get('/fapi/v1/userTrades',{symbol,startTime,endTime,limit:1000}));
    // fromId is incompatible with startTime/endTime. Split saturated ranges without losing same-ms fills.
    if(rows.length===1000) {
      if(startTime>=endTime) throw new JournalError(pagesError);
      const mid=Math.floor((startTime+endTime)/2);
      await trades(symbol,startTime,mid);
      return trades(symbol,mid+1,endTime);
    }
    for(const row of rows) {
      checkFee(row.commissionAsset,row.commission);
      events.push({symbol,id:symbol+':'+row.id,at:row.time,side:row.side==='BUY'?'buy':'sell',
        qty:row.qty,price:row.price,fee:row.commission,realized:row.realizedPnl,
        position:row.positionSide==='BOTH'?undefined:row.positionSide==='LONG'?'long':'short'});
    }
  }
  for(const symbol of symbols) await trades(symbol,startTime,endTime);
}

const execution=z.object({symbol:symbolSchema,execId:identifier,execTime:millis,execType:z.string(),
  execFee:signedDecimalText,feeCurrency:z.string().optional(),side:z.enum(['Buy','Sell'])}).passthrough();
const bybitFill=z.object({execQty:positive,execPrice:positive,closedSize:decimalText});
async function bybit(get:JournalGet,startTime:number,endTime:number,events:JournalEvent[]) {
  let cursor='';
  const seen=new Set<string>();
  do {
    if(seen.has(cursor)||seen.size>=1000) throw new JournalError(pagesError);
    seen.add(cursor);
    const raw=await get('/v5/execution/list',{category:'linear',settleCoin:'USDT',startTime,endTime,limit:100,...(cursor?{cursor}:{})});
    const result=z.object({list:z.array(execution),nextPageCursor:z.string()}).parse(raw);
    cursor=result.nextPageCursor;
    for(const row of result.list) {
      const symbol=row.symbol;
      if(!symbol.endsWith('USDT')) continue;
      checkFee(row.feeCurrency,row.execFee);
      const id=symbol+':'+row.execId,at=row.execTime;
      if(row.execType==='Funding') {
        events.push({symbol,id,at,funding:new Decimal(row.execFee).neg().toFixed(),position:row.side==='Buy'?'long':'short'});
      } else {
        const {execPrice,execQty,closedSize}=bybitFill.parse(row);
        events.push({symbol,id,at,side:row.side==='Buy'?'buy':'sell',qty:execQty,price:execPrice,fee:row.execFee,closedSize});
      }
    }
  } while(cursor);
}

const okxBill=z.object({instId:z.string(),billId:identifier,subType:z.string(),ts:millis}).passthrough();
const okxFill=z.object({px:positive,sz:positive,fee:signedDecimalText,pnl:signedDecimalText,fillTime:z.string().optional()});
const okxSides={
  buy:['1','102','106','127','204','270','324'],
  sell:['2','103','107','128','205','271','325'],
  openLong:['3','206','272','326'],openShort:['4','207','273','327'],
  closeLong:['5','100','104','112','125','208','274','328'],closeShort:['6','101','105','113','126','209','275','329'],
};
async function okx(get:JournalGet,begin:number,end:number,events:JournalEvent[]) {
  let after='';
  const seen=new Set<string>(),sizes=new Map<string,string>();
  while(true) {
    if(seen.has(after)||seen.size>=1000) throw new JournalError(pagesError);
    seen.add(after);
    const raw=await get('/api/v5/account/bills-archive',{instType:'SWAP',ccy:'USDT',begin,end,limit:100,...(after?{after}:{})});
    const rows=z.array(okxBill).parse(raw);
    for(const row of rows) {
      if(!row.instId.endsWith('-USDT-SWAP')) continue;
      const symbol=symbolSchema.parse(row.instId.replace('-USDT-SWAP','USDT')),id=symbol+':'+row.billId;
      if(row.subType==='173'||row.subType==='174') {
        events.push({symbol,id,at:row.ts,funding:signedDecimalText.parse(row.pnl)});
        continue;
      }
      const kind=Object.entries(okxSides).find(([,ids])=>ids.includes(row.subType))?.[0];
      if(!kind) continue;
      if(!sizes.size) {
        const instruments=await get('/api/v5/public/instruments',{instType:'SWAP'},true);
        for(const inst of z.array(z.object({instId:z.string(),ctVal:z.string(),ctValCcy:z.string()})).parse(instruments))
          if(inst.instId===inst.ctValCcy+'-USDT-SWAP') sizes.set(inst.instId,positive.parse(inst.ctVal));
      }
      const unit=sizes.get(row.instId);
      if(!unit) throw new JournalError('OKX не вернула размер контракта для одного из инструментов.');
      const {px,sz,fee,pnl,fillTime}=okxFill.parse(row);
      events.push({symbol,id,at:fillTime?millis.parse(fillTime):row.ts,price:px,qty:new Decimal(sz).mul(unit).toFixed(),
        fee:new Decimal(fee).neg().toFixed(),realized:pnl,side:['buy','openLong','closeShort'].includes(kind)?'buy':'sell',
        position:kind.endsWith('Long')?'long':kind.endsWith('Short')?'short':undefined});
    }
    if(rows.length<100) break;
    after=rows.at(-1)!.billId;
  }
}

export async function fetchHistory(keys:JournalCredentials,syncedAt:number|null,until:number,signal:AbortSignal,request?:typeof fetch) {
  const {verify,get}=journalClient(keys,signal,request);
  await verify();
  const events:JournalEvent[]=[];
  // Overlap for delayed postings. The storage key deduplicates all repeated executions.
  const from=syncedAt===null?until-30*day:syncedAt-15*60_000;
  if(from<until-89*day) throw new JournalError('Слишком долгий перерыв в истории. Требуется повторное подключение.');
  if(keys.exchange==='okx') await okx(get,from,until,events);
  else for(let start=from;start<=until;start+=7*day) {
    const end=Math.min(start+7*day-1,until);
    await (keys.exchange==='bybit'?bybit:binance)(get,start,end,events);
  }
  return events;
}

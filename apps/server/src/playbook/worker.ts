import {parentPort,workerData} from 'node:worker_threads';
import {setDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';
import {decodeDay} from './trades.ts';
import {DayCache} from './day-cache.ts';
import type {Exchange} from '../../../../packages/contracts/src/market.ts';

import {download,DownloadError} from './download.ts';

const {exchange,symbol,start}=workerData as {exchange:Exchange;symbol:string;start:number};
const date=new Date(start).toISOString().slice(0,10);
const name=encodeURIComponent(symbol);
setDefaultAutoSelectFamilyAttemptTimeout(1000);
async function load(aggregated:boolean){
  const kind=aggregated?'aggTrades':'trades';
  const url=exchange==='binance'
    ?'https://data.binance.vision/data/futures/um/daily/'+kind+'/'+name+'/'+name+'-'+kind+'-'+date+'.zip'
    :'https://public.bybit.com/trading/'+name+'/'+name+date+'.csv.gz';
  const day=await decodeDay(download(url),exchange,symbol,start,aggregated);
  return {day,aggregated};
}
async function loadDay(){
  const local=['127.0.0.1','localhost','::1'].includes(process.env.HOST??'127.0.0.1');
  const cache=local?new DayCache():undefined;
  const saved=await cache?.read(exchange,symbol,start);
  if(saved)return saved;
  let result;
  try{result=await load(false);}
  catch(error){
    if(exchange!=='binance'||error instanceof DownloadError&&error.status!==404)throw error;
    result=await load(true);
  }
  // A read-only or full volume must not prevent playback of a verified day.
  await cache?.save(exchange,symbol,start,result.day,result.aggregated).catch(()=>{
    console.warn('Не удалось сохранить день плэйбука',exchange,symbol,date);
  });
  return result;
}
try{
  const result=await loadDay();
  parentPort!.postMessage(result,[result.day.buffer]);
}catch(error){
  parentPort!.postMessage({status:error instanceof DownloadError?error.status:502,
    reason:error instanceof Error?error.message:'Archive unavailable'});
}

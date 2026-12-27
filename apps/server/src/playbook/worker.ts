import {parentPort,workerData} from 'node:worker_threads';
import {setDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';
import {decodeDay} from './trades.ts';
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
  parentPort!.postMessage({day,aggregated},[day.buffer]);
}
try{
  try{await load(false);}
  catch(error){
    if(exchange!=='binance'||error instanceof DownloadError&&error.status!==404)throw error;
    await load(true);
  }
}catch(error){
  parentPort!.postMessage({status:error instanceof DownloadError?error.status:502,
    reason:error instanceof Error?error.message:'Archive unavailable'});
}

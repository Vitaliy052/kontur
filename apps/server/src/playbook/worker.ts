import {parentPort,workerData} from 'node:worker_threads';
import {setDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';
import {decodeDay} from './trades.ts';
import type {Exchange} from '../../../../packages/contracts/src/market.ts';

import {download,DownloadError} from './download.ts';

const {exchange,symbol,start}=workerData as {exchange:Exchange;symbol:string;start:number};
const date=new Date(start).toISOString().slice(0,10);
const name=encodeURIComponent(symbol);
const url=exchange==='binance'
  ?'https://data.binance.vision/data/futures/um/daily/trades/'+name+'/'+name+'-trades-'+date+'.zip'
  :'https://public.bybit.com/trading/'+name+'/'+name+date+'.csv.gz';
setDefaultAutoSelectFamilyAttemptTimeout(1000);
try{
  const day=await decodeDay(download(url),exchange,symbol,start);
  parentPort!.postMessage({day},[day.buffer]);
}catch(error){
  parentPort!.postMessage({status:error instanceof DownloadError?error.status:502,
    reason:error instanceof Error?error.message:'Archive unavailable'});
}

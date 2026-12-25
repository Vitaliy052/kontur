import {mkdir,writeFile} from 'node:fs/promises';
import {binanceAdapter,binanceTransport} from '../../apps/server/src/exchanges/binance/adapter.ts';
import {TemporaryRestError} from '../../apps/server/src/exchanges/rest.ts';
import {setTimeout as sleep} from 'node:timers/promises';
import {archive} from './archive.ts';

if(!process.argv.includes('--download'))throw Error('Supply --download for public Binance history');
const symbols='BTC ETH SOL XRP DOGE BNB ADA LINK AVAX LTC SUI AAVE TRX BCH NEAR DOT FIL WIF 1000PEPE 1000SHIB TAO HBAR UNI ARB OP ENA PENDLE RENDER ZEC DASH'.split(' ').map(s=>s+'USDT');
const until=Date.parse('2026-12-18T00:00Z'),from=until-8*86400000;
const dir='output/formations/binance-'+until;
await mkdir(dir,{recursive:true});
const source=binanceTransport.rest+'/fapi/v1/klines';
const dataset={source,symbols,from,until,frame:'1m',start:from+86400000};
await writeFile(dir+'/sample.json',JSON.stringify(dataset,null,2));
const adapter=binanceAdapter(),signal=new AbortController();
process.once('SIGINT',()=>signal.abort());
const files=[];
for(const symbol of symbols){
  const read:NonNullable<typeof adapter.loadChartBars>=async(...args)=>{
    for(let i=0;;i++){
      try{return await adapter.loadChartBars!(...args);}
      catch(e){
        if(!(e instanceof TemporaryRestError)||i>=2)throw e;
        await sleep(2000*(i+1),undefined,{signal:signal.signal});
      }
    }
  };
  const {bars,...meta}=await archive(read,symbol,from,until,signal.signal,dir);
  files.push({...meta,count:bars.length});
  console.log(symbol,bars.length,meta.gaps.length);
  if(meta.gaps.length)console.warn('Excluded incomplete archive',symbol);
}
await writeFile(dir+'/manifest.json',JSON.stringify({...dataset,files},null,2));

import {Pool} from 'pg';
import {writeFile} from 'node:fs/promises';
import {binanceAdapter} from '../../apps/server/src/exchanges/binance/adapter.ts';
import {bybitAdapter} from '../../apps/server/src/exchanges/bybit/adapter.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
const pool=new Pool({connectionString:process.env.DATABASE_URL,options:'-c default_transaction_read_only=on',max:1});
const report={observedAt:new Date().toISOString(),readOnly:true,rows:[]};
for(const [venue,symbols,adapter] of [['bybit',['RAREUSDT','IDOLUSDT','ACTUSDT','BTCUSDT'],bybitAdapter()],['binance',['ZECUSDT','BTCUSDT','ETHUSDT','ACTUSDT'],binanceAdapter()]]) {
 let unavailable=false;
 for(const symbol of symbols) {
  const id=`${venue}:usdt-perp:${symbol}`;
  const {rows}=await pool.query('SELECT value FROM bars WHERE instrument_id=$1 ORDER BY open_at DESC LIMIT 500',[id]);
  const bars=rows.map(r=>r.value).reverse();
  const gaps=bars.slice(1).flatMap((b,i)=>b.openAt-bars[i].openAt>180000?[{from:bars[i].openAt,to:b.openAt,missing:(b.openAt-bars[i].openAt)/180000-1,previous:bars[i].close,next:b.open}]:[]);
  report.rows.push({id,source:'owner-public-bars',count:bars.length,first:bars[0]?.openAt,last:bars.at(-1)?.openAt,ageMs:Date.now()-(bars.at(-1)?.openAt??Date.now()),gaps:gaps.slice(-8),lastClose:bars.at(-1)?.close,flatZeroVolume:bars.filter(b=>b.turnover==='0'&&b.open===b.close).length});
  for(const frame of ['1m','3m','5m','15m']) {
   if(unavailable) continue;
   try {
    const now=Date.now();const native=await adapter.loadChartBars(symbol,frameBucket(now,frame)+frameMs(frame),100,AbortSignal.timeout(6000),frame);
    const matches=frame==='3m'?native.flatMap(b=>{const local=bars.find(x=>x.openAt===b.openAt);return local&&local.final&&b.final&&local.close!==b.close?[{openAt:b.openAt,local:local.close,native:b.close,quality:local.quality}]:[]}):[];
    report.rows.push({id,frame,source:'nativeREST',count:native.length,first:native[0]?.openAt,last:native.at(-1)?.openAt,lastClose:native.at(-1)?.close,mismatches:matches.slice(-8)});
   }catch(e){report.rows.push({id,frame,source:'nativeREST',unavailable:true,error:e.name});unavailable=true;}
  }
 }
}
await pool.end();await writeFile('output/chart-grid-refinement/public-market-diagnostics.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));

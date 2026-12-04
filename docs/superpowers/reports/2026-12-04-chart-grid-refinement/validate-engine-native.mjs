import {Pool} from 'pg';
import {writeFile} from 'node:fs/promises';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {binanceAdapter} from '../../apps/server/src/exchanges/binance/adapter.ts';
import {bybitAdapter} from '../../apps/server/src/exchanges/bybit/adapter.ts';
const pool=new Pool({connectionString:process.env.DATABASE_URL,options:'-c default_transaction_read_only=on -c statement_timeout=15000',max:1});
// Only public market tables are queried; no settings, markers or owner rows.
const store={
 bars:async(id,before,limit)=>(await pool.query('SELECT value FROM bars WHERE instrument_id=$1 AND open_at<$2 ORDER BY open_at DESC LIMIT $3',[id,before,limit])).rows.map(r=>r.value).reverse(),
 chartInstrument:async id=>(await pool.query(`SELECT value->>'tickSize' AS "tickSize",status FROM instruments WHERE id=$1`,[id])).rows[0],
 markers:async()=>[],gaps:async()=>[],
};
const engine=new Engine(store,{version:1,effectiveAt:Date.now(),value:profile},{publishBar(){},publishSignal(){},publishStatus(){}});
const report={observedAt:new Date().toISOString(),readOnly:true,limit:100,rows:[]};
try {
 for(const [venue,symbols,adapter] of [['bybit',['RAREUSDT','IDOLUSDT','ACTUSDT','BTCUSDT'],bybitAdapter()],['binance',['ZECUSDT','EVAAUSDT','BTCUSDT','ETHUSDT','ACTUSDT'],binanceAdapter()]]) for(const symbol of symbols) {
  const id=`${venue}:usdt-perp:${symbol}`;
  const selected=(process.env.MATRIX_IDS??'').split(',').filter(Boolean);
  if(selected.length&&!selected.includes(id))continue;
  const local=await store.bars(id,Number.MAX_SAFE_INTEGER,500);
  for(const frame of ['1m','3m','5m','15m']) {
   if(process.env.MATRIX_FRAMES&&!process.env.MATRIX_FRAMES.split(',').includes(frame))continue;
   const source=async(_id,before,limit,requestedFrame=frame)=>adapter.loadChartBars(symbol,before,limit,AbortSignal.timeout(10000),requestedFrame);
   const chart=await engine.chart(id,undefined,100,{days:30,frame,panels:false,load:source,native:source});
   report.rows.push({id,frame,count:chart.bars.length,first:chart.bars[0]?.openAt,last:chart.bars.at(-1)?.openAt,lastClose:chart.bars.at(-1)?.close,unavailable:chart.history?.unavailable??false,local3mLast:local.at(-1)?.openAt,local3mClose:local.at(-1)?.close});
  }
 }
}finally{engine.clearOutput();await pool.end();}
await writeFile(process.env.MATRIX_OUTPUT??'output/chart-grid-refinement/engine-native-matrix.json',JSON.stringify(report,null,2));
console.log(JSON.stringify({rows:report.rows.length,unavailable:report.rows.filter(r=>r.unavailable).length,report:process.env.MATRIX_OUTPUT??'output/chart-grid-refinement/engine-native-matrix.json'}));

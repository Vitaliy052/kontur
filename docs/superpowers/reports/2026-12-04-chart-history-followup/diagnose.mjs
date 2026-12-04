import {Pool} from 'pg';
import {writeFile} from 'node:fs/promises';
import {binanceAdapter} from '../../apps/server/src/exchanges/binance/adapter.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1,options:'-c default_transaction_read_only=on -c statement_timeout=15000'});
const store={
 bars:async(id,before,limit)=>(await pool.query('SELECT value FROM bars WHERE instrument_id=$1 AND open_at<$2 ORDER BY open_at DESC LIMIT $3',[id,before,limit])).rows.map(r=>r.value).reverse(),
 chartInstrument:async id=>(await pool.query(`SELECT value->>'tickSize' AS "tickSize",status FROM instruments WHERE id=$1`,[id])).rows[0],
 markers:async()=>[],gaps:async()=>[],
};
const adapter=binanceAdapter(),engine=new Engine(store,{version:1,effectiveAt:0,value:profile},{publishBar(){},publishSignal(){},publishStatus(){}});
const result={at:new Date().toISOString(),readOnly:true,rows:[]};
try{
for(const symbol of ['ZECUSDT','HYPEUSDT']){
 const id='binance:usdt-perp:'+symbol,local=await store.bars(id,Number.MAX_SAFE_INTEGER,1500);
 const frames={};
 for(const frame of ['1m','3m','5m','15m']){
  const step=frameMs(frame),end=frameBucket(Date.now(),frame)+step;
  const native=await adapter.loadChartBars(symbol,end,500,AbortSignal.timeout(15000),frame);
  frames[frame]=native;
 }
 const native=frames['3m'],byTime=new Map(native.map(b=>[b.openAt,b]));
 const mismatches=local.flatMap(b=>{
  const n=byTime.get(b.openAt);if(!n||!b.final||!n.final)return[];
  const fields=['open','high','low','close','turnover'].filter(k=>Math.abs(Number(b[k])-Number(n[k]))>Math.max(1e-8,Math.abs(Number(n[k]))*1e-8));
  return fields.length?[{openAt:b.openAt,fields,local:b,native:n}]:[];
 });
 const load=async(_id,before,limit)=>native.filter(b=>b.openAt<before).slice(-limit);
 const archive=await engine.chart(id,undefined,500,{days:30,frame:'3m',panels:false,load});
 const wrong=archive.bars.filter(b=>mismatches.some(m=>m.openAt===b.openAt&&m.local.close===b.close));
 const summary={id,localCount:local.length,nativeCount:native.length,overlap:local.filter(b=>byTime.has(b.openAt)).length,mismatches:mismatches.length,wrongInArchive:wrong.length,
  examples:mismatches.slice(-4),localFirst:local[0]?.openAt,localLast:local.at(-1)?.openAt};
 result.rows.push(summary);console.log(JSON.stringify(summary));
 await writeFile('output/chart-history-repair-2/'+symbol+'.json',JSON.stringify({id,local,frames,archive},null,2));
}
}finally{engine.clearOutput();await pool.end();}
await writeFile('output/chart-history-repair-2/diagnosis.json',JSON.stringify(result,null,2));

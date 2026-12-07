import {mkdir,writeFile} from 'node:fs/promises';
import {Store} from '../../apps/server/src/storage/store.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {defaultBtcGuard} from '../../packages/contracts/src/btc-guard.ts';
import {testDatabase} from './test-database.ts';
import {epoch,history,only,trade} from './scaling-fixtures.ts';

// Synthetic engine + real PostgreSQL replay. This does not measure live exchange delivery or a VPS.
const count=200,ticksPerInstrument=50;
const {pool,schema}=await testDatabase('btc_guard_burst');
const results=[];
try {
  for(const enabled of [false,true]) {
    const store=new Store(pool);let commitCalls=0,snapshotBars=0,published=0;
    const commit=store.commit.bind(store);
    store.commit=async(...args)=>{commitCalls++;snapshotBars+=args[1].length;return commit(...args);};
    const settings=only('volume');settings.btcGuard={...defaultBtcGuard,enabled};
    Object.assign(settings.volume,{bars:2,minimum:'0',multiplier:'2',cooldownSec:0});
    const engine=new Engine(store,{version:1,effectiveAt:epoch,value:settings},{publishBar(){},publishSignal(){published++;},publishStatus(){}});
    await engine.recover();
    const btc='binance:usdt-perp:BTCUSDT';
    engine.seed(btc,history(),epoch);engine.setScanning(btc,false);
    const ids=Array.from({length:count},(_,i)=>'binance:usdt-perp:BURST'+(enabled?'ON':'OFF')+i+'USDT');
    for(const id of ids) engine.seed(id,history().map(b=>({...b,turnover:'100'})),epoch);
    try {
      for(let t=0;t<=60_000;t+=1000) await engine.observe({...trade(t,t===60_000?'101':'100'),instrumentId:btc});
      const start=performance.now(),cpu=process.cpuUsage();
      for(let tick=0;tick<ticksPerInstrument;tick++) for(const id of ids)
        await engine.observe({...trade(61_000+tick,'100','200',String(tick)),instrumentId:id});
      const elapsedMs=performance.now()-start,usedCpu=process.cpuUsage(cpu);
      const stored=await pool.query('SELECT count(*) FROM signals WHERE instrument_id=ANY($1)',[ids]);
      const committed=Number(stored.rows[0].count);
      if(committed!==(enabled?0:count)) throw Error('Unexpected burst result');
      results.push({enabled,instruments:count,ticks:count*ticksPerInstrument,committed,published,commitCalls,snapshotBars,
        elapsedMs,cpuMs:(usedCpu.user+usedCpu.system)/1000,suppressed:engine.btcGuardStatus().exchanges.binance.suppressed});
    } finally {engine.clearOutput();}
  }
  const report={kind:'synthetic-engine-real-postgresql',schema,venue:'binance',results,
    limits:'Local process; 200 simultaneous volume episodes. Not live exchange latency, multi-client websocket load, or VPS capacity proof.'};
  await mkdir('output/btc-guard',{recursive:true});
  await writeFile('output/btc-guard/burst.json',JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
} finally {await pool.end();}

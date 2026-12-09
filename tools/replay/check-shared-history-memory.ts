import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {SharedChartHistory} from '../../apps/server/src/market/shared-chart-history.ts';
import {frameMs} from '../../packages/contracts/src/time.ts';

if(!process.env.TEST_DATABASE_URL)throw Error('Use .env.scaling-test');
if(!global.gc)throw Error('Use --expose-gc');
const now=Date.UTC(2026,11,8),step=frameMs('1m'),before=now-3600000;
const cache=new SharedChartHistory(async(_id,before,count,frame)=>Array.from({length:count},(_,i)=>({openAt:before-(count-i)*frameMs(frame),
  open:'100',high:'104',low:'99',close:'102',turnover:'100000',quality:'complete',final:true,revision:0})),{now:()=>now});
const samples:unknown[]=[],cpu=process.cpuUsage(),started=performance.now();
const sample=(name:string)=>{global.gc!();samples.push({name,memory:process.memoryUsage(),cache:cache.stats()});};
sample('empty');
for(let i=0;i<2000;i++) {
  const bars=await cache.read('binance:usdt-perp:CAT'+i+'USDT',before,250,'1m',undefined,{fixed:true});assert.equal(bars.length,250);
  assert(cache.stats().bytes<=32*1024*1024);if(i%500===499)sample('catalogue '+(i+1));
}
const id='binance:usdt-perp:HOTUSDT';
for(let i=0;i<400;i++) {
  await cache.read(id,before-i*250*step,250,'1m',undefined,{fixed:true});
  await cache.read(id,before,250,'1m',undefined,{fixed:true});
}
sample('100000 bars scrolled with visible window reread');
await mkdir('output/shared-history',{recursive:true});
await writeFile('output/shared-history/memory.json',JSON.stringify({samples,elapsedMs:performance.now()-started,cpu:process.cpuUsage(cpu)},null,2));
console.log(JSON.stringify({samples,elapsedMs:performance.now()-started,cpu:process.cpuUsage(cpu)}));

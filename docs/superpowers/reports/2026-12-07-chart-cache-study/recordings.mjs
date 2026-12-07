import {readFileSync} from 'node:fs';
import Decimal from 'decimal.js';
import assert from 'node:assert/strict';
import {frameMs,frameBucket} from '../../../../packages/contracts/src/time.ts';

const fixtures=['HYPEUSDT','ZECUSDT'].map(s=>JSON.parse(readFileSync('tests/fixtures/chart-history/'+s+'.json')));
const comparisons=[];
for(const fixture of fixtures){
  for(const frame of ['3m','5m','15m']){
    const groups=new Map();
    for(const minute of fixture.frames['1m'].filter(b=>b.final)){
      const start=frameBucket(minute.openAt,frame);
      if(!groups.has(start))groups.set(start,[]);
      groups.get(start).push(minute);
    }
    let checked=0,ohlcDiff=0,turnoverDiff=0;
    for(const native of fixture.frames[frame].filter(b=>b.final)){
      const parts=groups.get(native.openAt);
      if(parts?.length!==frameMs(frame)/60000)continue;
      assert(parts.every((b,i)=>b.openAt===native.openAt+i*60000));
      const ohlc=[parts[0].open,Decimal.max(...parts.map(b=>b.high)),Decimal.min(...parts.map(b=>b.low)),parts.at(-1).close];
      if(!ohlc.every((v,i)=>new Decimal(v).eq(native[['open','high','low','close'][i]])))ohlcDiff++;
      if(!Decimal.sum(...parts.map(b=>b.turnover)).eq(native.turnover))turnoverDiff++;
      checked++;
    }
    comparisons.push({symbol:fixture.id,frame,checked,ohlcDiff,turnoverDiff});
  }
}
// Object-layout probe. Independent JSON parses, synthetic instrument keys,
// public recorded candle shapes. V8 may share strings. Not process RSS.
const samples=fixtures.flatMap(f=>Object.values(f.frames).map(b=>JSON.stringify(b.filter(x=>x.final).slice(-250))));
global.gc();
const initial=process.memoryUsage().heapUsed,cache=new Map();
const heap=[];
for(let i=0;i<100*4;i++){
  const rows=JSON.parse(samples[i%samples.length]);
  cache.set(i,new Map(rows.map(row=>[row.openAt,row])));
  if(i===79||i===399){
    global.gc();heap.push({series:cache.size,bars:cache.size*250,heapMiB:(process.memoryUsage().heapUsed-initial)/1048576});
  }
}
console.log(JSON.stringify({comparisons,heap},null,2));

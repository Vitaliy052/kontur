// Offline comparison. Run from repository root with node --env-file=.env.scaling-test.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {queueNativeRequests,loadNativeChartPage} from '../../../../apps/server/src/market/chart-history.ts';
import {frameMs,frameBucket} from '../../../../packages/contracts/src/time.ts';
import {Engine} from '../../../../apps/server/src/market/engine.ts';
import {Store} from '../../../../apps/server/src/storage/store.ts';
import {testDatabase} from '../../../../tools/replay/test-database.ts';

const start=Date.UTC(2026,11,4,12,10,10);
const frames=['1m','5m','15m','1h'];
const depth=250;
const bar=(at,step,now)=>({openAt:at,open:'10',low:'10',high:'12',
  close:at+step<=now?'11':String(10+(now%10000)/10000),turnover:'1200',quality:'complete',final:at+step<=now,revision:0});
const series=(before,n,frame,now)=>Array.from({length:n},(_,i)=>bar(before-(n-i)*frameMs(frame),frameMs(frame),now));

// Each wave is simultaneous. All requests finish before virtual time advances.
// 2 s is an experimental maximum age for a mutable tail, not an exchange rule.
async function experiment(mode,waves,historical=false) {
  const clock=Date.now;
  let now=start,calls=0,rows=0,errors=0;
  const cache=new Map(),pending=new Map();
  Date.now=()=>now;
  try {
    const fetch=queueNativeRequests(async(id,before,n,frame)=>{
      calls++;rows+=n;
      return series(before,n,frame,now);
    });
    async function read(id,frame,n) {
      const step=frameMs(frame),before=frameBucket(historical?start:now,frame)+(historical?0:step);
      const key=[id,frame,before,n].join('|');
      const load=(count)=>loadNativeChartPage({now,before,frame,days:365,limit:count,page:(cursor,amount)=>fetch(id,cursor,amount,frame)});
      if(mode==='current')return load(n);
      if(mode==='range'){
        const rangeKey=[id,frame,historical?'fixed':'live'].join('|');
        const old=cache.get(rangeKey);
        const slice=page=>({...page,bars:page.bars.slice(-n)});
        if(old&&old.before===before&&old.n>=n&&(historical||now-old.time<2000))return slice(old.page);
        if(pending.has(rangeKey)){
          await pending.get(rangeKey);
          return read(id,frame,n);
        }
        const count=Math.max(n,old?.n??0);
        const reuse=old&&old.n>=count&&before>=old.before&&before-old.before<=2*step;
        const work=load(reuse?3:count).then(page=>{
          if(!page.history.unavailable){
            if(reuse){
              const rows=new Map(old.page.bars.filter(b=>b.final&&b.openAt>=before-count*step).map(b=>[b.openAt,b]));
              page.bars.forEach(b=>rows.set(b.openAt,b));
              page={...page,bars:[...rows.values()].sort((a,b)=>a.openAt-b.openAt)};
            }
            cache.set(rangeKey,{before,n:count,time:now,page});
          }
          return page;
        }).finally(()=>pending.delete(rangeKey));
        pending.set(rangeKey,work);return slice(await work);
      }
      const hit=cache.get(key);
      if(hit&&(historical||now-hit.time<2000))return hit.page;
      if(pending.has(key))return pending.get(key);
      const recent=cache.get(id+'|'+frame+'|last');
      // Reuse only the common, confirmed closed prefix. A long idle interval
      // or larger requested depth refetches the full window in this prototype.
      const reuse=mode==='split'&&!historical&&recent&&recent.n>=n&&before>=recent.before&&before-recent.before<=2*step;
      const work=load(reuse?3:n).then(page=>{
        if(page.history.unavailable)return page;
        if(reuse){
          const parts=new Map(recent.page.bars.filter(b=>b.final&&b.openAt>=before-n*step&&b.openAt<before).map(b=>[b.openAt,b]));
          for(const b of page.bars)parts.set(b.openAt,b);
          page={...page,bars:[...parts.values()].sort((a,b)=>a.openAt-b.openAt).slice(-n)};
        }
        cache.set(key,{time:now,page});
        cache.set(id+'|'+frame+'|last',{before,n,page});
        return page;
      }).finally(()=>pending.delete(key));
      pending.set(key,work);return work;
    }
    for(const wave of waves){
      now=start+wave.ms;
      await Promise.all(wave.ids.flatMap((id,i)=>frames.map(async frame=>{
        const n=wave.depth?.[i]??depth;
        const page=await read(id,frame,n);
        if(page.history.unavailable){errors++;return;}
        const step=frameMs(frame),end=frameBucket(historical?start:now,frame)+(historical?0:step);
        assert.equal(page.bars.length,n);
        page.bars.forEach((b,j)=>{
          assert.equal(b.openAt,end-(n-j)*step);
          assert.equal(b.final,historical||j<n-1);
          if(b.final)assert.equal(b.close,'11');
        });
      })));
    }
    return {calls,rows,errors};
  }finally{Date.now=clock;}
}
const wave=(ms,n,id='A')=>({ms,ids:Array(n).fill(id)});
const cases=[
 ['one wave', [wave(0,100)]],
 ['one minute',Array.from({length:100},(_,i)=>wave(i*600,1))],
 ['fixed signal time',Array.from({length:100},(_,i)=>wave(i*600,1)),true],
 ['100 different symbols',Array.from({length:100},(_,i)=>wave(i*600,1,'A'+i))],
 ['concentrated watchlist',Array.from({length:100},(_,i)=>wave(i*600,1,i%5===4?'other'+i:'A'+(i%2)))],
 ['10 different symbols together',[{ms:0,ids:Array.from({length:10},(_,i)=>'A'+i)}]],
 ['different depths',Array.from({length:100},(_,i)=>({...wave(i*600,1),depth:[i%2?100:500]}))],
];
const traffic={};
for(const [name,waves,historical] of cases){
  traffic[name]={};
  for(const mode of ['current','pageTTL','split','range'])traffic[name][mode]=await experiment(mode,waves,historical);
}
// Wire size of recorded closed bars, one frame at a time. No HTTP, markers or OI.
const bytes={};
for(const symbol of ['HYPEUSDT','ZECUSDT']){
  const fixture=JSON.parse(readFileSync('tests/fixtures/chart-history/'+symbol+'.json'));
  bytes[symbol]={};
  for(const [frame,rows] of Object.entries(fixture.frames)){
    const json=JSON.stringify(rows.filter(b=>b.final).slice(-250));
    bytes[symbol][frame]={raw:Buffer.byteLength(json),gzip:gzipSync(json).length};
  }
}
// Independent SQL probe. Empty panel tables, deterministic candle exchange;
// compare engine.chart with sharing an exactly identical successful historical
// build inside one wave. Never use such a cache for unrestricted owner payloads.
const {pool,schema}=await testDatabase('chart_cache_probe');
const dbRuns=[];
try {
  const id='binance:usdt-perp:PROBEUSDT';
  await pool.query("insert into instruments(id,value,status,first_seen,last_seen) values($1,$2,'trading',0,0)",[id,{tickSize:'0.01'}]);
  const settings=await new Store(pool).currentSettings();
  for(const shared of [false,true,true,false]){
    let queries=0,builds=0;
    const store=new Store({query:(...args)=>{queries++;return pool.query(...args);}});
    const engine=new Engine(store,settings,{});
    const native=queueNativeRequests(async(_,before,n,frame)=>series(before,n,frame,start));
    const memo=new Map();
    const t=performance.now();
    const data=await Promise.all(Array.from({length:16},()=>Promise.all(frames.map(frame=>{
      if(shared&&memo.has(frame))return memo.get(frame);
      builds++;const result=engine.chart(id,undefined,depth,{days:30,at:start,panels:true,frame,native});
      if(shared)memo.set(frame,result);
      return result;
    }))));
    for(const response of data.flat())assert.equal(response.bars.length,depth);
    dbRuns.push({shared,builds,queries,ms:Math.round(performance.now()-t)});
  }
}finally{await pool.end();}
console.log(JSON.stringify({traffic,bytes,dbRuns,schema},null,2));

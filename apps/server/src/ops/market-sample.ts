import {createWriteStream,mkdirSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import type {Engine} from '../market/engine.ts';

// Local, time-limited observations. No additional exchange requests or alert delivery.
export function startMarketSample(engine:Engine,minutes:number,stop:AbortSignal,transport?:()=>unknown){
  if(!Number.isInteger(minutes)||minutes<1||minutes>120||stop.aborted)return;
  const start=Date.now(),end=start+minutes*60000;
  try{mkdirSync('output',{recursive:true});}
  catch{console.warn('Не удалось создать каталог для замеров');return;}
  const out=createWriteStream('output/market-'+start+'.jsonl',{flags:'wx',highWaterMark:1048576});
  let version=-1,skipped=0;
  if(engine.density)engine.density.sampleUntil=end;
  engine.metrics.sampleTrades(true);
  const finish=()=>{
    engine.metrics.sampleTrades(false);
    clearInterval(timer);
    stop.removeEventListener('abort',finish);
    if(!out.destroyed)out.end(JSON.stringify({finished:Date.now(),skipped})+'\n');
  };
  const timer=setInterval(()=>{
    const now=Date.now();
    if(out.writableNeedDrain)skipped++;
    else{
      const feed=engine.density?.list(now);
      const sources=Object.fromEntries(Object.entries(engine.sources).map(([name,s])=>
        [name,{state:s.state,active:s.active,selected:s.selected,ready:s.ready,lag:s.lagMs,at:s.at,unavailable:s.unavailableIds?.length??0}]));
      const settings=engine.settings;
      const config=version!==settings.version?settings.value.density:undefined;
      version=settings.version;
      const data={start,now,end,version,config,sources,transport:transport?.(),cores:availableParallelism(),cpu:process.cpuUsage(),
        heap:process.memoryUsage().heapUsed,metrics:engine.metrics.snapshot(),feed,
        withoutMaker:feed&&engine.density?.sampleControl(feed.asOf),
        observations:feed&&engine.density?.sampleObservations(feed.asOf)};
      out.write(JSON.stringify(data)+'\n');
    }
    if(now>=end)finish();
  },1000).unref();
  out.on('error',()=>{console.warn('Ошибка записи замеров рынка');finish();});
  stop.addEventListener('abort',finish,{once:true});
}

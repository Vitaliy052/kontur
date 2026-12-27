import type {MarketObservation,Stream} from '../adapter.ts';

type Lane={stream?:Stream;ready:boolean;lastTrade:number;delay:number;timer?:NodeJS.Timeout};
export const pairCounters=()=>({retries:0,late:0,duplicates:0,covered:0,trades:0,overThreeSeconds:0,maxMs:0});

// Only one copy of each public event reaches the supervisor. A mark alone
// cannot prove that the surviving lane is still receiving trades.
export function pairedStream(open:(send:(event:MarketObservation)=>void)=>Stream,
  deliver:(event:MarketObservation)=>void,signal:AbortSignal,stats:ReturnType<typeof pairCounters>):Stream {
  const ready=Promise.withResolvers<void>(),done=Promise.withResolvers<string>();
  void ready.promise.catch(()=>{});
  const lanes:Lane[]=Array.from({length:2},()=>({ready:false,lastTrade:0,delay:1000}));
  const seen=new Map<string,number>();
  let stopped=false,paused=false;
  function finish(reason:string){
    if(stopped)return;
    stopped=true;
    signal.removeEventListener('abort',abort);
    for(const lane of lanes){clearTimeout(lane.timer);lane.stream?.close();}
    ready.reject(Error(reason));done.resolve(reason);
  }
  const abort=()=>finish('Остановка потока');
  function failed(lane:Lane,reason:string){
    if(stopped)return;
    const wasReady=lane.ready,last=lane.lastTrade;
    lane.stream=undefined;lane.ready=false;lane.lastTrade=0;
    const other=lanes.find(x=>x!==lane)!;
    const covered=other.ready&&other.lastTrade&&
      (Date.now()-other.lastTrade<=5000||(!last&&Date.now()-other.lastTrade<30000));
    if(!other.stream||(wasReady&&!covered)){
      finish(reason);return;
    }
    if(wasReady)stats.covered++;
    lane.timer=setTimeout(()=>{stats.retries++;connect(lane);},lane.delay+Math.random()*500);
    lane.delay=Math.min(30000,lane.delay*2);
  }
  function connect(lane:Lane){
    if(stopped)return;
    const since=Date.now();
    let stream:Stream;
    try{
      stream=open(event=>{
        if(stopped||lane.stream!==stream||event.kind==='oi')return;
        const {receivedAt:now,eventAt:at,instrumentId:id}=event;
        const lag=now-at;
        // A socket draining stale packets cannot drive live signals. Losing
        // both feeds invokes normal gap recording and warm-up.
        if(event.kind!=='liquidation'&&lag>5000){
          stats.late++;stream.close();failed(lane,'Задержка потока Binance более 5 с');return;
        }
        if(event.kind==='trade'){
          lane.lastTrade=now;
          if(now-since>=60000)lane.delay=1000;
        }
        const key=id+'/'+(event.kind==='trade'?'t'+event.tradeId:event.kind==='mark'?'m'+at:
          'l'+at+'/'+event.point.long+'/'+event.point.short+'/'+event.referencePrice+'/'+event.qtyBase);
        for(const [k,t] of seen){if(now-t<15000)break;seen.delete(k);}
        if(seen.has(key)){stats.duplicates++;return;}
        if(seen.size>=65536){finish('Переполнение буфера повторов Binance');return;}
        seen.set(key,now);
        if(event.kind==='trade'){
          stats.trades++;if(lag>3000)stats.overThreeSeconds++;
          stats.maxMs=Math.max(stats.maxMs,lag);
        }
        deliver(event);
      });
    }catch{failed(lane,'Не удалось открыть поток Binance');return;}
    lane.stream=stream;
    void stream.ready.then(()=>{
      if(stopped||lane.stream!==stream)return;
      lane.ready=true;ready.resolve();
      if(paused)stream.setPaused?.(true);
    },()=>{}); // openSocket always settles done on handshake failure.
    void stream.done.then(reason=>{if(lane.stream===stream)failed(lane,reason);});
  }
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted)abort();else for(const lane of lanes)connect(lane);
  return {ready:ready.promise,done:done.promise,close:abort,setPaused(value){
    paused=value;
    for(const lane of lanes)lane.stream?.setPaused?.(value);
  }};
}

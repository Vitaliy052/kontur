import type {MarketObservation,Stream} from './adapter.ts';

type Open=(symbols:string[],deliver:(event:MarketObservation)=>void)=>Stream;

export function manageStream(open:Open,symbols:string[],deliver:(event:MarketObservation)=>void) {
  let stopped=false,paused=false;
  let finish!:(reason:string)=>void;
  const done=new Promise<string>(resolve=>{finish=resolve;});
  let candidate:Stream|undefined;
  let forwardingInitial=true;
  const initial=open(symbols,event=>{if(!stopped&&forwardingInitial) deliver(event);});
  let active=initial;
  function watch(stream:Stream) {
    void stream.done.then(reason=>{
      if(active!==stream||stopped) return;
      close(reason);
    });
  }
  function close(reason='Остановка потока') {
    if(stopped) return;
    stopped=true;
    finish(reason);
    candidate?.close();
    active.close();
  }
  watch(initial);

  async function replace(next:string[],onSwitch:()=>void) {
    if(stopped||candidate) return false;
    let firstTrade!:()=>void;
    const traded=new Promise<void>(resolve=>{firstTrade=resolve;});
    const pending:MarketObservation[]=[];
    let timeout:ReturnType<typeof setTimeout>|undefined;
    let stream:Stream|undefined;
    try{
      stream=open(next,event=>{
        if(stopped) return;
        if(active===stream) deliver(event);
        else if(candidate===stream&&event.kind==='trade') {
          if(pending.length>=8192) {stream?.close();return;}
          pending.push(event);
          firstTrade();
        }
      });
      candidate=stream;
      const ready=await Promise.race([
        Promise.all([stream.ready,traded]).then(()=>true),
        stream.done.then(()=>false),
        new Promise<false>(resolve=>{timeout=setTimeout(()=>resolve(false),20_000);}),
      ]);
      if(!ready||stopped) return false;
      onSwitch();
      const previous=active;
      active=stream;
      if(paused)active.setPaused?.(true);
      forwardingInitial=false;
      watch(stream);
      previous.close();
      // CandleSeries deduplicates overlapping trades by ID. Auxiliary messages
      // come from a single connection on either side of the switch.
      for(const event of pending) deliver(event);
      return true;
    }catch{return false;}
    finally{
      clearTimeout(timeout);
      candidate=undefined;
      if(stream&&stream!==active) stream.close();
    }
  }

  return {ready:initial.ready,done,close,replace,setPaused(value:boolean){
    paused=value;
    if(!stopped)active.setPaused?.(value);
  }};
}

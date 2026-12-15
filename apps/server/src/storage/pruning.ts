// Each cleanup has its own schedule so a slow DELETE cannot stall the market tick.
export function schedulePrune(run:(now:number)=>Promise<void>,interval:number,onError:(err:unknown)=>void) {
  const minute=60_000;
  let due=Date.now()+minute;
  let running:Promise<void>|undefined;
  return {
    tick(now:number) {
      if(running||now<due) return;
      running=run(now).then(()=>{
        due=Date.now()+interval;
      },err=>{
        due=Date.now()+minute;
        onError(err);
      }).finally(()=>{running=undefined;});
    },
    drain:()=>running,
  };
}

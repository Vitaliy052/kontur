// Use a local fallback for browsers that support timeouts but not AbortSignal.any.
export function withTimeout(signal:AbortSignal,ms:number) {
  if(signal.aborted)return signal;
  const timeout=AbortSignal.timeout(ms);
  if(typeof AbortSignal.any==='function')return AbortSignal.any([signal,timeout]);
  const controller=new AbortController();
  function abort(this:AbortSignal){
    signal.removeEventListener('abort',abort);
    timeout.removeEventListener('abort',abort);
    controller.abort(this.reason);
  }
  signal.addEventListener('abort',abort);
  timeout.addEventListener('abort',abort);
  return controller.signal;
}

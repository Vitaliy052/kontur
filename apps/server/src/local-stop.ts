import {access} from 'node:fs/promises';
import {join} from 'node:path';

// Stop-Process bypasses the signal handlers on Windows. The local launcher
// gives each run its own stop file, including requests made during startup.
export function watchLocalStop(args:string[],stop:()=>void,dir='.pg'){
  const option='--local-stop=';
  const id=args.find(arg=>arg.startsWith(option))?.slice(option.length);
  if(!id||!/^[a-f0-9]{32}$/.test(id))return;
  const request=join(dir,'kontur-stop-'+id);
  let cancelled=false,timer:NodeJS.Timeout|undefined;
  const check=async()=>{
    const requested=await access(request).then(()=>true,()=>false);
    if(cancelled)return;
    if(requested)stop();
    else timer=setTimeout(check,1000).unref();
  };
  void check();
  return ()=>{cancelled=true;clearTimeout(timer);};
}

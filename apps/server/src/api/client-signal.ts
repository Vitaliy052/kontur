import type {FastifyReply} from 'fastify';

export async function whileConnected<T>(reply:FastifyReply,read:(signal:AbortSignal)=>Promise<T>,graceMs=0){
  const controller=new AbortController();
  let timer:NodeJS.Timeout|undefined;
  const close=()=>{
    if(reply.raw.writableFinished)return;
    if(graceMs)timer=setTimeout(()=>controller.abort(),graceMs).unref();
    else controller.abort();
  };
  reply.raw.once('close',close);
  if(reply.raw.destroyed)controller.abort();
  try{return await read(controller.signal);}
  finally{clearTimeout(timer);reply.raw.removeListener('close',close);}
}

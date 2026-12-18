import type {FastifyReply} from 'fastify';

export async function whileConnected<T>(reply:FastifyReply,read:(signal:AbortSignal)=>Promise<T>){
  const controller=new AbortController();
  const close=()=>{if(!reply.raw.writableFinished)controller.abort();};
  reply.raw.once('close',close);
  if(reply.raw.destroyed)close();
  try{return await read(controller.signal);}
  finally{reply.raw.removeListener('close',close);}
}

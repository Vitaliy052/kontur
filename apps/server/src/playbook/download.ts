const partBytes=8*1024*1024;
const maximum=512*1024*1024;

export class DownloadError extends Error{
  status:number;
  constructor(status:number){super('Archive HTTP '+status);this.status=status;}
}

// Resume a stalled download only when the server can prove the next byte
// belongs to the same file. The decoder also verifies the entire member CRC.
export async function* download(url:string,fetcher:typeof fetch=fetch){
  let offset=0,total:number|undefined,etag:string|undefined,retried=false;
  while(total===undefined||offset<total){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),15000);
    let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
    try{
      const end=Math.min(total??maximum,offset+partBytes)-1;
      const response=await fetcher(url,{headers:{Range:'bytes='+offset+'-'+end,
        ...(etag?{'If-Range':etag}:{})},signal:controller.signal,redirect:'error'});
      if(!response.ok||!response.body){
        await response.body?.cancel();
        throw new DownloadError(response.status);
      }
      reader=response.body.getReader();
      const tag=response.headers.get('etag');
      let until:number|undefined;
      if(response.status===206){
        const match=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range')??'');
        if(!match||+match[1]!==offset||+match[2]>end||+match[2]<offset||
          +match[3]>maximum||+match[2]>=+match[3]||(total!==undefined&&total!==+match[3])||
          (etag&&tag!==etag))throw Error('Invalid archive range');
        until=+match[2]+1;
        total=+match[3];
        if(until!==total&&!tag)throw Error('Missing archive identifier');
      }else if(response.status===200&&!offset){
        const size=Number(response.headers.get('content-length'));
        if(size>maximum)throw Error('Archive too large');
        until=total=size||undefined;
      }else throw Error('Archive changed during download');
      etag=tag??undefined;
      for(;;){
        timer.refresh();
        const {done,value}=await reader.read();
        if(done)break;
        offset+=value.length;
        if(offset>(until??maximum))throw Error('Unexpected archive length');
        yield value;
      }
      if(until===undefined)return;
      if(offset!==until)throw Error('Incomplete archive range');
    }catch(error){
      if(retried||offset&&!etag||(!controller.signal.aborted&&!(error instanceof TypeError)))throw error;
      retried=true;
    }finally{
      clearTimeout(timer);
      controller.abort();
      await reader?.cancel().catch(()=>{});
    }
  }
}

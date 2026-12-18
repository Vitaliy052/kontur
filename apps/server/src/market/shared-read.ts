// A cached metric can belong to several cards. A disconnect cancels only
// work still in progress, and only after the final reader leaves.
export class SharedRead<T> {
  private controller=new AbortController();
  private readers=0;
  private readonly value:Promise<T>;
  constructor(load:(signal:AbortSignal)=>Promise<T>){
    this.value=load(this.controller.signal);
  }
  get cancelled(){return this.controller.signal.aborted;}
  async read(signal?:AbortSignal):Promise<T>{
    this.readers++;
    let left=false;
    const leave=()=>{
      if(left)return;
      left=true;
      if(--this.readers===0)this.controller.abort();
    };
    signal?.addEventListener('abort',leave,{once:true});
    if(signal?.aborted)leave();
    try{return await this.value;}
    finally{
      signal?.removeEventListener('abort',leave);
      if(!left)this.readers--;
    }
  }
}

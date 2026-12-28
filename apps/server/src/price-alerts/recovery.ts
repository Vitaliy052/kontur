import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readdir,readFile,rename,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {decimalText,instrumentSchema} from '../../../../packages/contracts/src/market.ts';

const id=z.string().uuid(),time=z.number().int().nonnegative();
const crossing=z.object({
  trade:z.object({instrumentId:instrumentSchema,price:decimalText,eventAt:time}),
  now:time,up:z.boolean(),generation:time.nullable(),
  levels:z.array(z.object({id,version:time,eventId:id})).min(1).max(200),
});
const receipt=z.object({id,at:time});
export type Crossing=z.infer<typeof crossing>;

// The live process owns the database advisory lock. Separate directories
// keep different local databases apart without writing credentials.
export function localRecovery(connection:string){
  const url=new URL(connection);
  const scope=createHash('sha256').update(url.host+url.pathname).digest('hex').slice(0,24);
  return new AlertRecovery(join('.pg','alert-recovery',scope));
}

export class AlertRecovery{
  private directory:string;
  private staged=new Map<string,Set<string>>();
  private remember(path:string,tmp:string){
    let files=this.staged.get(path);
    if(!files)this.staged.set(path,files=new Set());
    files.add(tmp);
  }
  constructor(directory:string){this.directory=directory;}
  // A receipt can arrive before cleanup of its crossing has finished.
  private path(key:string,confirmation:boolean){
    return join(this.directory,(confirmation?'receipt-':'')+id.parse(key)+'.json');
  }
  async save(key:string,value:Crossing|z.infer<typeof receipt>){
    try{
      const path=this.path(key,!('levels' in value));
      await mkdir(this.directory,{recursive:true,mode:0o700});
      const tmp=path+'.'+randomUUID()+'.tmp';
      try{
        await writeFile(tmp,JSON.stringify(value),{flag:'wx',flush:true,mode:0o600});
      }catch(error){await unlink(tmp).catch(()=>{});throw error;}
      // A flushed file is already recoverable even if Windows delays rename.
      try{await rename(tmp,path);}
      catch(error){
        this.remember(path,tmp);
        console.warn('Событие сохранено во временном файле',error);
      }
      return true;
    }catch(error){
      console.error('Не удалось записать резервную копию события',error);
      return false;
    }
  }
  async remove(key:string,confirmation=false){
    const path=this.path(key,confirmation);
    const files=this.staged.get(path);
    this.staged.delete(path);
    for(const file of [...files??[],path]){
      try{await unlink(file);}
      catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')console.error('Не удалось убрать обработанное событие',error);}
    }
  }
  async pending({interrupted=false}={}){
    const records:(Crossing|(z.infer<typeof receipt>&{legacy?:boolean}))[]=[];
    const seen=new Set<string>();
    const files=await readdir(this.directory).catch(error=>{
      if(error.code==='ENOENT')return [];
      throw error;
    });
    // Only the startup owner scans interrupted writes. A concurrent reader
    // must not consume a file which is still being flushed by save().
    for(const file of files.sort()){
      const tmp=interrupted&&file.match(/^(.+\.json)\.([\da-f-]+)\.tmp$/);
      if(tmp&&!id.safeParse(tmp[2]).success)continue;
      if(!tmp&&!file.endsWith('.json'))continue;
      const name=tmp?tmp[1]:file;
      try{
        const data=JSON.parse(await readFile(join(this.directory,file),'utf8'));
        const value=z.union([crossing,receipt]).parse(data);
        const confirmation=!('levels' in value);
        const key=confirmation?value.id:value.levels[0].eventId;
        const legacy=confirmation&&name===key+'.json';
        const path=this.path(key,confirmation&&!legacy);
        if(join(this.directory,name)!==path)throw Error('Несовпадение номера события');
        if(tmp)this.remember(path,join(this.directory,file));
        // A final file sorts before its temporary copies. A crossing and
        // a receipt may legitimately share the same event UUID.
        if(seen.has(path))continue;
        seen.add(path);
        records.push(legacy?{...value,legacy:true}:value);
      }catch{
        console.error('Не удалось прочитать резервное событие',file);
      }
    }
    return records.sort((a,b)=>('now' in a?a.now:a.at)-('now' in b?b.now:b.at));
  }
}

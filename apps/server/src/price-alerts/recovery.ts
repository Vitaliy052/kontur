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
        await rename(tmp,path);
      }catch(error){await unlink(tmp).catch(()=>{});throw error;}
      return true;
    }catch(error){
      console.error('Не удалось записать резервную копию события',error);
      return false;
    }
  }
  async remove(key:string,confirmation=false){
    try{await unlink(this.path(key,confirmation));}
    catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')console.error('Не удалось убрать обработанное событие',error);}
  }
  async pending(){
    const records:(Crossing|(z.infer<typeof receipt>&{legacy?:boolean}))[]=[];
    const files=await readdir(this.directory).catch(error=>{
      if(error.code==='ENOENT')return [];
      throw error;
    });
    for(const file of files.sort()){
      if(!file.endsWith('.json'))continue;
      try{
        const data=JSON.parse(await readFile(join(this.directory,file),'utf8'));
        const value=z.union([crossing,receipt]).parse(data);
        const key='levels' in value?value.levels[0].eventId:value.id;
        if(!('levels' in value)&&file===key+'.json'){
          records.push({...value,legacy:true});
          continue;
        }
        if(join(this.directory,file)!==this.path(key,!('levels' in value)))throw Error('Несовпадение номера события');
        records.push(value);
      }catch{
        console.error('Не удалось прочитать резервное событие',file);
      }
    }
    return records.sort((a,b)=>('now' in a?a.now:a.at)-('now' in b?b.now:b.at));
  }
}

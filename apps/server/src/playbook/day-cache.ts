import {randomUUID} from 'node:crypto';
import {mkdir,readFile,readdir,rename,stat,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gzipSync,gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {instrumentSchema} from '../../../../packages/contracts/src/market.ts';
import {dayMs} from './trades.ts';

// Writes run in the archive worker. Cache hits use asynchronous decompression
// so they need neither a new worker nor synchronous zlib on the scanner loop.
const unpack=promisify(gunzip);
const payloadBytes=86400*5*Float64Array.BYTES_PER_ELEMENT;
const filePattern=/^v1-(binance|bybit)-[A-Z0-9\p{Script=Han}]{2,40}-\d{13}\.gz$/u;

export class DayCache{
  private root:string;
  private limit:number;
  constructor(root=join('.pg','playbook'),limit=64){this.root=root;this.limit=limit;}
  private key(exchange:string,symbol:string,start:number){
    instrumentSchema.parse(exchange+':usdt-perp:'+symbol);
    const key='v1-'+exchange+'-'+symbol+'-'+start+'.gz';
    if(!filePattern.test(key)||start%dayMs!==0)throw Error('Invalid archive key');
    return key;
  }
  async read(exchange:string,symbol:string,start:number){
    const key=this.key(exchange,symbol,start);
    try{
      const path=join(this.root,key);
      if((await stat(path)).size>payloadBytes+8192)return;
      const raw=await unpack(await readFile(path),{maxOutputLength:payloadBytes+512});
      if(raw.length!==payloadBytes+1+Buffer.byteLength(key)||raw[0]>1||
        raw.toString('utf8',payloadBytes+1)!==key)return;
      const day=new Float64Array(86400*5);
      new Uint8Array(day.buffer).set(raw.subarray(1,1+payloadBytes));
      return {day,aggregated:raw[0]===1};
    }catch{return;}
  }
  async save(exchange:string,symbol:string,start:number,day:Float64Array,aggregated:boolean){
    const key=this.key(exchange,symbol,start);
    if(day.byteLength!==payloadBytes)throw Error('Incomplete archive day');
    const data=gzipSync(Buffer.concat([Buffer.from([Number(aggregated)]),
      Buffer.from(day.buffer,day.byteOffset,day.byteLength),Buffer.from(key)]),{level:1});
    await mkdir(this.root,{recursive:true});
    const path=join(this.root,key),temp=path+'.'+randomUUID()+'.tmp';
    try{
      await writeFile(temp,data,{flag:'wx'});
      await rename(temp,path);
    }finally{await unlink(temp).catch(()=>{});}
    const names=(await readdir(this.root)).filter(name=>filePattern.test(name));
    if(names.length<=this.limit)return;
    const entries=await Promise.all(names.map(async name=>{
      const path=join(this.root,name);
      return {path,time:(await stat(path).catch(()=>null))?.mtimeMs??0};
    }));
    entries.sort((a,b)=>b.time-a.time);
    for(const entry of entries.slice(this.limit))await unlink(entry.path).catch(()=>{});
  }
}

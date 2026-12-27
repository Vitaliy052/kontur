import {createGunzip,createInflateRaw,crc32} from 'node:zlib';
import {Readable} from 'node:stream';
import {Decimal} from '../market/decimal.ts';
import {pipeline} from 'node:stream/promises';
import type {Bar,Exchange} from '../../../../packages/contracts/src/market.ts';

export const dayMs=86_400_000;
const width=5,compressedLimit=512*1024*1024,expandedLimit=3*1024**3;
export const emptyDay=()=>new Float64Array(86400*width);

// A packed day occupies 3.3 MiB irrespective of the number of trades.
export function addTrade(day:Float64Array,second:number,price:number,turnover:number){
  if(!Number.isInteger(second)||second<0||second>=86400||!(price>0)||!(turnover>=0)||!Number.isFinite(price+turnover))
    throw Error('Invalid trade');
  const i=second*width;
  if(!day[i])day[i]=day[i+1]=day[i+2]=price;
  else{
    day[i+1]=Math.max(day[i+1],price);
    day[i+2]=Math.min(day[i+2],price);
  }
  day[i+3]=price;
  day[i+4]+=turnover;
}

const decimal=(n:number)=>String(n).includes('e')?new Decimal(n).toFixed():String(n);
export function candles(day:Float64Array,dayStart:number,from:number,before:number,step:number){
  const bars:Bar[]=[];
  for(let openAt=from;openAt+step<=before;openAt+=step){
    const first=(openAt-dayStart)/1000*width;
    let open=0,high=0,low=Infinity,close=0,volume=0;
    for(let i=first;i<first+step/1000*width;i+=width){
      if(!day[i])continue;
      open ||= day[i];
      high=Math.max(high,day[i+1]);low=Math.min(low,day[i+2]);
      close=day[i+3];volume+=day[i+4];
    }
    if(open)bars.push({openAt,open:decimal(open),high:decimal(high),low:decimal(low),close:decimal(close),
      turnover:decimal(Number(volume.toPrecision(15))),final:true,quality:'complete',revision:0});
  }
  return bars;
}

// Binance distributes a single deflated CSV with known sizes in its local
// ZIP header. Stream only the member and check its length and CRC before use.
async function* member(source:AsyncIterable<Uint8Array>,exchange:Exchange,check:{size?:number;crc?:number}){
  let bytes=0,header=Buffer.alloc(0),remaining:number|undefined;
  for await(const chunk of source){
    bytes+=chunk.byteLength;
    if(bytes>compressedLimit)throw Error('Archive too large');
    if(exchange==='bybit'){yield chunk;continue;}
    let data:Uint8Array=chunk;
    if(remaining===undefined){
      header=Buffer.concat([header,chunk]);
      if(header.length<30)continue;
      const offset=30+header.readUInt16LE(26)+header.readUInt16LE(28);
      if(header.readUInt32LE(0)!==0x04034b50||header.readUInt16LE(8)!==8||(header.readUInt16LE(6)&9)||offset>8192)
        throw Error('Unsupported ZIP');
      if(header.length<offset)continue;
      remaining=header.readUInt32LE(18);
      check.size=header.readUInt32LE(22);check.crc=header.readUInt32LE(14);
      if(!remaining||check.size>expandedLimit)throw Error('Invalid ZIP size');
      data=header.subarray(offset);
    }
    const length=Math.min(remaining,data.length);
    if(length)yield data.subarray(0,length);
    remaining-=length;
  }
  if(exchange==='binance'&&remaining!==0)throw Error('Incomplete ZIP');
}

export async function decodeDay(source:AsyncIterable<Uint8Array>,exchange:Exchange,symbol:string,start:number,aggregated=false){
  const day=emptyDay(),check:{size?:number;crc?:number}={};
  let size=0,crc=0,rest='',rows=0,last=-1;
  const decoder=new TextDecoder();
  const binance=exchange==='binance';
  function parse(row:string){
    if(!row||row==='\r')return;
    if(!rows&&row.startsWith(aggregated?'agg_trade_id,price,':binance?'id,price,qty,':'timestamp,symbol,side,'))return;
    const cols=row.split(',',aggregated?6:binance?5:10);
    if(!binance&&cols[1]!==symbol)throw Error('Unexpected symbol');
    const time=binance?Number(cols[aggregated?5:4]):Number(cols[0])*1000;
    const second=Math.floor((time-start)/1000);
    if(second<last)throw Error('Unordered trade archive');
    const price=Number(cols[binance?1:4]),quote=aggregated?price*Number(cols[2]):Number(cols[binance?3:9]);
    addTrade(day,second,price,quote);
    rows++;last=second;
  }
  await pipeline(Readable.from(member(source,exchange,check)),binance?createInflateRaw():createGunzip(),async stream=>{
    for await(const chunk of stream){
      size+=chunk.length;
      if(size>expandedLimit)throw Error('Archive too large');
      if(binance)crc=crc32(chunk,crc);
      const text=rest+decoder.decode(chunk,{stream:true});
      let begin=0,end;
      while((end=text.indexOf('\n',begin))!==-1){
        parse(text.slice(begin,end));begin=end+1;
      }
      rest=text.slice(begin);
      if(rest.length>4096)throw Error('Invalid archive row');
    }
    parse(rest+decoder.decode());
  });
  if(!rows||binance&&(crc!==check.crc||size!==check.size))throw Error('Incomplete archive');
  return day;
}

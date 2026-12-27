import Fastify from 'fastify';
import {expect,it,vi} from 'vitest';
import {crc32,deflateRawSync,gzipSync} from 'node:zlib';
import {Readable} from 'node:stream';
import {registerPlaybook} from '../../apps/server/src/api/playbook.ts';
import {download} from '../../apps/server/src/playbook/download.ts';
import {TradeArchive} from '../../apps/server/src/playbook/archive.ts';
import {addTrade,candles,decodeDay,emptyDay} from '../../apps/server/src/playbook/trades.ts';
import {secondFrames,playbookStep,utcDay} from '../../packages/contracts/src/playbook.ts';
import {chartFrames} from '../../packages/contracts/src/time.ts';
import {windowFor,batch} from '../../apps/web/src/features/playbook/timeline.ts';
import {elapsedLabel} from '../../apps/web/src/features/chart/price-ruler.ts';

const start=Date.UTC(2025,10,25),symbol='SOLUSDT',id='binance:usdt-perp:'+symbol;
it('resumes only a contiguous archive with the original identifier',async()=>{
  for(const changed of [false,true]){
    const fetcher=vi.fn<typeof fetch>();
    const range=(from:number,tag:string)=>new Response(from?'def':'abc',{status:206,headers:{
      'content-range':'bytes '+from+'-'+(from+2)+'/6',etag:tag}});
    fetcher.mockResolvedValueOnce(range(0,'first')).mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(range(3,changed?'second':'first'));
    const read=async()=>{
      const rows=[];
      for await(const part of download('https://example.test',fetcher))rows.push(part);
      return Buffer.concat(rows).toString();
    };
    if(changed)await expect(read()).rejects.toThrow('range');
    else expect(await read()).toBe('abcdef');
    expect(fetcher.mock.calls[2][1]?.headers).toMatchObject({Range:'bytes=3-5','If-Range':'first'});
  }
});
function zip(csv:string){
  const packed=deflateRawSync(csv),header=Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50);
  header.writeUInt16LE(8,8);
  header.writeUInt32LE(crc32(csv),14);
  header.writeUInt32LE(packed.length,18);
  header.writeUInt32LE(Buffer.byteLength(csv),22);
  return Buffer.concat([header,packed]);
}

it('decodes both trade formats across chunk boundaries, keeping true OHLC and empty seconds',async()=>{
  const data=[[10,101],[80,105],[80,100],[999,102],[1000,99],[4999,107],[5000,126]];
  const csv=['id,price,qty,quote_qty,time,is_buyer_maker',...data.map(([t,p],i)=>[i,p,2,p*2,start+t,false].join(','))].join('\r\n');
  const gz=data.map(([t,p])=>[(start+t)/1000,symbol,'Sell',2,p,'PlusTick','id',0,2,p*2].join(',')).join('\n');
  const packed=zip(csv);
  const a=await decodeDay(Readable.from([packed.subarray(0,7),packed.subarray(7)]),'binance',symbol,start);
  const b=await decodeDay(Readable.from([gzipSync(gz)]),'bybit',symbol,start);
  const seconds=candles(a,start,start,start+6000,1000);
  expect(seconds).toEqual(candles(b,start,start,start+6000,1000));
  expect(seconds.map(row=>row.openAt-start)).toEqual([0,1000,4000,5000]);
  expect(seconds[0]).toMatchObject({open:'101',high:'105',low:'100',close:'102',turnover:'816'});
  expect(candles(a,start,start,start+5999,5000)).toMatchObject([{open:'101',high:'107',low:'99',close:'107',turnover:'1228'}]);
  await expect(decodeDay(Readable.from([packed.subarray(0,-2)]),'binance',symbol,start)).rejects.toThrow();
  packed[14]^=1;
  await expect(decodeDay(Readable.from([packed]),'binance',symbol,start)).rejects.toThrow();
  await expect(decodeDay(Readable.from([gzipSync(gz).subarray(0,-5)]),'bybit',symbol,start)).rejects.toThrow();
});

it('bounds all five pages to UTC days without changing regular charts or revealing a future close',()=>{
  for(const frame of secondFrames){
    expect(chartFrames).not.toContain(frame);
    const step=playbookStep(frame);
    for(const t of [start,start+1,start+2345678,start+86399999]){
      const r=windowFor(frame,t,start+2*86400000);
      expect(r.start+r.position*r.step).toBe(Math.floor(t/step)*step);
      expect(utcDay(r.end-1)).toBe(utcDay(r.end-batch*step));
      expect(r.position).toBeGreaterThan(batch);
    }
  }
  expect(elapsedLabel(0,15000,true)).toBe('15 с');
  expect(elapsedLabel(0,65000,true)).toBe('1 мин 5 с');
});

it('shares a day across readers, cancels after the last reader and allows cached reads offline',async()=>{
  const gate=Promise.withResolvers<Float64Array>();
  const load=vi.fn(async(_exchange:string,_symbol:string,_start:number,signal:AbortSignal)=>{
    await gate.promise;signal.throwIfAborted();return emptyDay();
  });
  const a=new TradeArchive(load),one=new AbortController(),two=new AbortController();
  const first=a.read(id,start,one.signal),second=a.read(id,start,two.signal);
  one.abort();gate.resolve(emptyDay());
  await Promise.all([first,second]);
  expect(load).toHaveBeenCalledOnce();
  const offline=AbortSignal.abort();
  expect(await a.read(id,start,two.signal,offline)).toBeInstanceOf(Float64Array);
  await expect(a.read(id,start+86400000,two.signal,offline)).rejects.toThrow();
  const last=new AbortController();
  const cancelled=a.read(id,start+86400000,last.signal);
  last.abort();
  await expect(cancelled).rejects.toThrow();
});

it('validates second requests and serves every interval from one cached trading day',async()=>{
  const app=Fastify(),day=emptyDay();
  addTrade(day,0,10,100);addTrade(day,1,11,220);addTrade(day,30,999,1);
  const source=vi.fn(async()=>day);
  registerPlaybook(app,{chartInstrument:async()=>({tickSize:'0.01',status:'trading',turnover24h:null,priceChange24h:null})},
    new AbortController().signal,undefined,new TradeArchive(source));
  const read=(frame:string,limit=1,before=start+30000)=>app.inject({url:'/api/playbook/seconds',
    query:{instrumentId:id,frame,before:String(before),limit:String(limit)}});
  try{
    for(const frame of ['1m','2s','0s'])expect((await read(frame)).statusCode).toBe(400);
    expect((await read('1s',481)).statusCode).toBe(400);
    expect((await read('1s',40)).statusCode).toBe(400);
    expect((await read('5s',1,start+1)).statusCode).toBe(400);
    expect((await read('5s',1,utcDay(Date.now())+5000)).statusCode).toBe(404);
    expect(source).not.toHaveBeenCalled();
    for(const frame of secondFrames){
      const response=await read(frame,30000/playbookStep(frame));
      expect(response.statusCode).toBe(200);
      const page=response.json();
      expect(page.tickSize).toBe('0.01');
      expect(page.bars).toHaveLength(frame==='1s'?2:1);
      expect(page.bars.at(-1).close).toBe('11');
    }
    expect(source).toHaveBeenCalledOnce();
  }finally{await app.close();}
});

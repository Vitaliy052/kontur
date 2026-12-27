import Fastify from 'fastify';
import {expect,it,vi} from 'vitest';
import {crc32,deflateRawSync,gzipSync} from 'node:zlib';
import {Readable} from 'node:stream';
import {registerPlaybook} from '../../apps/server/src/api/playbook.ts';
import {download} from '../../apps/server/src/playbook/download.ts';
import {collectRecent,RecentBinance} from '../../apps/server/src/playbook/recent.ts';
import {RestClient} from '../../apps/server/src/exchanges/rest.ts';
import {ChartNetwork} from '../../apps/server/src/exchanges/chart-network.ts';
import {TradeArchive} from '../../apps/server/src/playbook/archive.ts';
import {addTrade,candles,decodeDay,emptyDay} from '../../apps/server/src/playbook/trades.ts';
import {secondFrames,playbookStep,utcDay} from '../../packages/contracts/src/playbook.ts';
import {chartFrames} from '../../packages/contracts/src/time.ts';
import {windowFor,batch,weekTargets} from '../../apps/web/src/features/playbook/timeline.ts';
import {DayCache} from '../../apps/server/src/playbook/day-cache.ts';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {elapsedLabel} from '../../apps/web/src/features/chart/price-ruler.ts';

const start=Date.UTC(2025,10,25),symbol='SOLUSDT',id='binance:usdt-perp:'+symbol;
it('keeps seven closed UTC days at the chosen wall time including midnight and month rollover',()=>{
  const now=Date.UTC(2026,0,3,7);
  for(const offset of [0,10000,81200000]){
    const days=weekTargets(utcDay(now)+offset,now);
    expect(days).toHaveLength(7);
    for(const [i,at] of days.entries()){
      expect(utcDay(at-1)).toBe(Date.UTC(2025,11,27+i));
      expect(at%86400000).toBe(offset);
      const range=windowFor('10s',at,now);
      expect(utcDay(range.end-1)).toBe(utcDay(at-1));
    }
  }
});

it('loads a saved day after restart, rejects wrong dates and broken files, and bounds local storage',async()=>{
  const root=await mkdtemp(join(tmpdir(),'kontur-days-'));
  const day=emptyDay(),first=new DayCache(root,2);
  addTrade(day,86399,123,246);
  const next=start+86400000;
  try{
    await first.save('binance',symbol,start,day,true);
    const second=new DayCache(root,2);
    const cached=await second.read('binance',symbol,start);
    expect(cached?.aggregated).toBe(true);
    expect(cached?.day.at(-1)).toBe(246);
    const file=join(root,(await readdir(root))[0]);
    const good=await readFile(file);
    await writeFile(file.replace(String(start),String(next)),good);
    expect(await second.read('binance',symbol,next)).toBeUndefined();
    await writeFile(file,good.subarray(0,-4));
    expect(await second.read('binance',symbol,start)).toBeUndefined();
    await second.save('bybit',symbol,next,day,false);
    expect(await readdir(root)).toHaveLength(2);
    expect((await second.read('bybit',symbol,next))?.aggregated).toBe(false);
  }finally{await rm(root,{force:true,recursive:true});}
});

it('uses disk once across frames without network after restart, including recent Binance and Bybit',async()=>{
  const root=await mkdtemp(join(tmpdir(),'kontur-replay-')),files=new DayCache(root);
  const app=Fastify(),network=new ChartNetwork();
  network.setLocalOnly(true);
  const source=vi.fn(async()=>{throw Error('Network disabled');});
  const read=vi.spyOn(files,'read');
  const start=utcDay(Date.now())-86400000;
  const before=start+43200000;
  registerPlaybook(app,{chartInstrument:async()=>({tickSize:'0.01',status:'trading',turnover24h:null,priceChange24h:null})},
    new AbortController().signal,network,new TradeArchive(source,files));
  try{
    for(const exchange of ['binance','bybit']){
      const day=emptyDay(),price=exchange==='bybit'?10:20;
      addTrade(day,43199,price,100);
      await files.save(exchange,symbol,start,day,exchange==='binance');
      await Promise.all(secondFrames.map(async frame=>{
        const result=await app.inject({url:'/api/playbook/seconds',query:{instrumentId:exchange+':usdt-perp:'+symbol,
          frame,before:String(before),limit:String(240000/playbookStep(frame))}});
        expect(result.statusCode).toBe(200);
        expect(result.json().bars).toMatchObject([{close:String(price)}]);
      }));
    }
    expect(read).toHaveBeenCalledTimes(2);
    const missing=await app.inject({url:'/api/playbook/seconds',query:{instrumentId:id,frame:'30s',
      before:String(before-86400000),limit:'480'}});
    expect(missing.statusCode).toBe(503);
    expect(source).not.toHaveBeenCalled();
  }finally{await app.close();await rm(root,{force:true,recursive:true});}
});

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

it('also decodes Binance aggregate day archives with quantity and trade time in different columns',async()=>{
  const header='agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker';
  const csv=[header,'11,90.01,2,12,16,'+start+',true','12,91,3,17,17,'+(start+999)+',false'].join('\n');
  const data=await decodeDay(Readable.from([zip(csv)]),'binance',symbol,start,true);
  expect(candles(data,start,start,start+1000,1000)).toMatchObject([{open:'90.01',close:'91',turnover:'453.02'}]);
});

it('paginates by inclusive ID through tied timestamps and rejects missing trades',async()=>{
  const page=Array.from({length:1000},(_,i)=>({a:i+100,T:start+999,p:'10',q:'1'}));
  const read=vi.fn().mockResolvedValueOnce(page).mockResolvedValueOnce([
    {a:1100,T:start+999,p:'11',q:'2'},{a:1101,T:start+1000,p:'1000',q:'2'}]);
  const signal=new AbortController().signal;
  const result=await collectRecent(symbol,start,start+1000,signal,read);
  expect(candles(result,start,start,start+1000,1000)).toMatchObject([{close:'11',turnover:'10022'}]);
  expect(Object.fromEntries(read.mock.calls[1][0])).toEqual({fromId:'1100',limit:'1000',symbol});
  read.mockResolvedValueOnce(page).mockResolvedValueOnce([{a:1101,T:start+1000,p:'11',q:'2'}]);
  await expect(collectRecent(symbol,start,start+1000,signal,read)).rejects.toThrow('Discontinuous');
});

it('replays a recent Binance day across all frames from one four-minute API window without a daily ZIP',async()=>{
  const app=Fastify(),client=new RestClient('https://example.test',400);
  const from=utcDay(Date.now())-8*3600_000;
  const get=vi.spyOn(client,'get').mockResolvedValue([{a:1,T:from,p:'101',q:'0.3'}]);
  const archive=new TradeArchive(vi.fn(async()=>{throw Error('Missing daily file');}));
  registerPlaybook(app,{chartInstrument:async()=>({tickSize:'0.1',status:'trading',turnover24h:null,priceChange24h:null})},
    new AbortController().signal,undefined,archive,new RecentBinance(client));
  try{
    for(const frame of secondFrames){
      const range=windowFor(frame,from+60000,Date.now(),true);
      expect(range.end).toBe(from+240000);
      const response=await app.inject({url:'/api/playbook/seconds',query:{instrumentId:id,frame,
        before:String(range.end),limit:String(range.pageSize)}});
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({aggregated:true,bars:[{openAt:from,turnover:'30.3'}]});
    }
    expect(get).toHaveBeenCalledOnce();
  }finally{await app.close();}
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

import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {WebSocketServer} from 'ws';
import {expect,it,vi} from 'vitest';
import {bybitAdapter,bybitTransport} from '../../apps/server/src/exchanges/bybit/adapter.ts';
import {bybitFunding,bybitMessages} from '../../apps/server/src/exchanges/bybit/normalize.ts';
import type {MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';
import {CandleSeries} from '../../apps/server/src/market/candles.ts';

const sample=JSON.parse(readFileSync('tests/fixtures/bybit/public-samples.json','utf8'));
const liquidation=JSON.parse(readFileSync('tests/fixtures/bybit/liquidation-documented.json','utf8')).frame;
const catalog=sample.rest.catalog.body;
const candle=sample.rest.candle.body;
const oid=sample.rest.oi.body;
const trade=JSON.parse(sample.ws.frames.trade.raw);
const ticker=JSON.parse(sample.ws.frames.ticker.raw);
const recordedAt=sample.ws.frames.trade.receivedAt as number;
const adapter=()=>bybitAdapter({...bybitTransport,weightPerMin:60_000});
const signal=()=>new AbortController().signal;
it('reads fractional funding and a string settlement timestamp from a Bybit ticker',()=>{
  expect(bybitFunding([ticker.data]).get('BTCUSDT')).toEqual({rate:0.00004253,nextAt:1795622400000});
  expect(bybitFunding([{...ticker.data,nextFundingTime:''}]).size).toBe(0);
});

it('loads the final catalog page and joins quote turnover for trading crypto USDT perpetuals',async()=>{
  const btc=catalog.result.list[0];
  const first={...catalog,result:{...catalog.result,nextPageCursor:'first%3DBTCUSDT%26last%3DBTCUSDT',list:[
    btc,{...btc,symbol:'BTCUSDC',settleCoin:'USDC'},{...btc,symbol:'BTCUSDTZ26',contractType:'LinearFutures'},
    {...btc,symbol:'BTCUPUSDT',status:'PendingOpen'},{...btc,symbol:'BTCNEWUSDT',isPreListing:true},
    {...btc,symbol:'AAPLUSDT',underlyingTicker:'AAPL',marketRegion:'US'},
  ]}};
  const last={...catalog,result:{...catalog.result,list:[{...btc,symbol:'ETHUSDT',baseCoin:'ETH'},
    {...btc,symbol:'INNOUSDT',baseCoin:'INNO',symbolType:'innovation'},{...btc,symbol:'TSLAUSDT',symbolType:'stock'},btc]}};
  vi.stubGlobal('fetch',async (url:URL)=>{
    expect(url.searchParams.get('category')).toBe('linear');
    if(url.pathname==='/v5/market/tickers') {
      return Response.json({...catalog,result:{category:'linear',list:[{...ticker.data,symbol:'ETHUSDT',lastPrice:'2000',turnover24h:'123456',volume24h:'67'}]}});
    }
    expect(url.pathname).toBe('/v5/market/instruments-info');
    if(!url.searchParams.has('cursor')) return Response.json(first);
    expect(url.searchParams.get('cursor')).toBe('first=BTCUSDT&last=BTCUSDT');
    return Response.json(last);
  });
  try {
    const discarded=vi.fn();
    const instruments=await adapter().loadUniverse(signal(),discarded);
    expect(discarded).toHaveBeenCalledWith(7,10);
    expect(instruments).toEqual([
      expect.objectContaining({id:'bybit:usdt-perp:BTCUSDT',price:null,turnover24h:null}),
      expect.objectContaining({id:'bybit:usdt-perp:ETHUSDT',base:'ETH',tickSize:'0.10',qtyStep:'0.001',price:'2000',turnover24h:'123456'}),
      expect.objectContaining({id:'bybit:usdt-perp:INNOUSDT'}),
    ]);
  } finally {vi.unstubAllGlobals();}
});

it('loads sorted closed 3m candles in quote turnover',async()=>{
  const before=1795605300000;
  const older=1795604940000;
  const oldest=1795604760000;
  vi.stubGlobal('fetch',async (url:URL)=>{
    expect(url.pathname).toBe('/v5/market/kline');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({symbol:'BTCUSDT',category:'linear',interval:'3',end:'1795605299999'});
    const rows=[...candle.result.list,[String(oldest),...candle.result.list[1].slice(1)],[String(older),...candle.result.list[0].slice(1)]];
    return Response.json({...candle,result:{...candle.result,list:rows}});
  });
  try {
    const bars=await adapter().loadHistory('BTCUSDT',before,3,signal());
    expect(bars.map(b=>[b.openAt,b.turnover,b.final])).toEqual([
      [oldest,'8732277.9575',true],[older,'6866988.7699',true],[1795605120000,'8732277.9575',true],
    ]);
  } finally {vi.unstubAllGlobals();}
});

it('keeps OI history at native five-minute observations with no inferred mark',async()=>{
  vi.stubGlobal('fetch',async (url:URL)=>{
    expect(url.pathname).toBe('/v5/market/open-interest');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({symbol:'BTCUSDT',category:'linear',intervalTime:'5min',endTime:'1795605414766',limit:'2'});
    return Response.json(oid);
  });
  try {
    expect(await adapter().loadOiHistory('BTCUSDT',1795605414767,2,signal())).toEqual([
      {time:1795605000000,base:'69604.53900000',mark:null,markAt:null},
      {time:1795605300000,base:'69618.09299999',mark:null,markAt:null},
    ]);
  } finally {vi.unstubAllGlobals();}
});

it('rejects JSON error envelopes returned with HTTP 200',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json({retCode:10006,retMsg:'Too many visits',result:{}}));
  try {await expect(adapter().loadUniverse(signal())).rejects.toThrow('10006');}
  finally {vi.unstubAllGlobals();}
});

it('normalizes each matching public trade in one frame and counts repeated IDs once in the candle',()=>{
  const events:MarketObservation[]=[];
  const process=bybitMessages(new Set(['BTCUSDT']),new Set(),x=>events.push(x));
  const t=trade.data[0];
  const second={...t,i:'trade-two',p:'2.5',v:'3',T:t.T+1};
  const data=[t,{...t,s:'ETHUSDT'},second,{...t,i:'invalid',p:'0'}];
  process(JSON.stringify({...trade,data}),recordedAt);
  expect(events).toMatchObject([
    {kind:'trade',instrumentId:'bybit:usdt-perp:BTCUSDT',tradeId:t.i,eventAt:t.T,quoteTurnover:'1527.9264'},
    {kind:'trade',instrumentId:'bybit:usdt-perp:BTCUSDT',tradeId:'trade-two',eventAt:t.T+1,quoteTurnover:'7.5'},
  ]);
  const series=new CandleSeries([],t.T-200_000);
  process(JSON.stringify({...trade,data:[second]}),recordedAt);
  for(const event of events) if(event.kind==='trade') series.apply(event);
  expect(series.current?.turnover).toBe('1535.4264');
});

it('takes OI and mark timestamps only from ticker messages carrying each field',()=>{
  const events:MarketObservation[]=[];
  const process=bybitMessages(new Set(['BTCUSDT']),new Set(),x=>events.push(x));
  const delta=(data:object,offset:number)=>process(JSON.stringify({...ticker,type:'delta',ts:ticker.ts+offset,data:{symbol:'BTCUSDT',...data}}),recordedAt);
  delta({openInterest:'100'},-1);
  expect(events).toHaveLength(0);
  process(JSON.stringify(ticker),recordedAt);
  delta({lastPrice:'58765.10'},100);
  delta({markPrice:'58765.20'},200);
  delta({lastPrice:'58765.30'},300);
  delta({openInterest:'69555.907'},400);
  expect(events).toMatchObject([
    {kind:'mark',eventAt:ticker.ts,price:'58766.40'},
    {kind:'oi',eventAt:ticker.ts,point:{time:ticker.ts,base:'69555.906',mark:'58766.40',markAt:ticker.ts}},
    {kind:'mark',eventAt:ticker.ts+200,price:'58765.20'},
    {kind:'oi',eventAt:ticker.ts+400,point:{time:ticker.ts+400,base:'69555.907',mark:'58765.20',markAt:ticker.ts+200}},
  ]);
});

it('maps Bybit bankruptcy estimates to the side of the liquidated position',()=>{
  const events:MarketObservation[]=[];
  const process=bybitMessages(new Set(['ROSEUSDT']),new Set(),x=>events.push(x));
  const short=liquidation.data[0];
  const long={...short,S:'Buy',v:'100',p:'0.05'};
  process(JSON.stringify({...liquidation,data:[short,long]}),recordedAt);
  expect(events).toMatchObject([
    {kind:'liquidation',eventAt:short.T,priceBasis:'bankruptcy',referencePrice:'0.04499',qtyBase:'20000',point:{time:short.T,long:'0',short:'899.8'}},
    {kind:'liquidation',eventAt:long.T,priceBasis:'bankruptcy',referencePrice:'0.05',qtyBase:'100',point:{time:long.T,long:'5',short:'0'}},
  ]);
});

it('distinguishes heartbeat, repeated acknowledgements, and explicit subscription errors',()=>{
  const process=bybitMessages(new Set(),new Set(['1','2']),()=>{});
  const ack=JSON.parse(sample.ws.frames.ack.raw);
  expect(process(JSON.stringify({...ack,op:'ping',ret_msg:'pong'}),recordedAt)).toBe('other');
  expect(process(JSON.stringify({...ack,req_id:'1'}),recordedAt)).toBe('ack');
  expect(process(JSON.stringify({...ack,req_id:'1'}),recordedAt)).toBe('other');
  expect(process(JSON.stringify({...ack,req_id:'2',success:false}),recordedAt)).toBe('error');
});

it('distinguishes invalid market data from an unrelated topic',()=>{
  const process=bybitMessages(new Set(['BTCUSDT']),new Set(),()=>{});
  expect(process(JSON.stringify({...trade,data:[{}]}),recordedAt)).toBe('invalid');
  expect(process(JSON.stringify({...ticker,data:null}),recordedAt)).toBe('invalid');
  expect(process(JSON.stringify({...trade,topic:'publicTrade.ETHUSDT'}),recordedAt)).toBe('other');
});

it('awaits every Bybit subscription acknowledgement across sockets',async()=>{
  const ws=new WebSocketServer({port:0,host:'127.0.0.1'});
  await once(ws,'listening');
  const address=ws.address();
  if(!address||typeof address==='string') throw Error('Expected a TCP WebSocket server');
  const topics:string[][]=[];
  const lastAck=Promise.withResolvers<()=>void>();
  const delivered=Promise.withResolvers<MarketObservation>();
  ws.on('connection',socket=>{
    const shard:string[]=[];
    topics.push(shard);
    socket.on('message',raw=>{
      const command=JSON.parse(raw.toString()) as {op:string;req_id:string;args:string[]};
      shard.push(...command.args);
      const ack={...JSON.parse(sample.ws.frames.ack.raw),req_id:command.req_id};
      if(command.args.includes('allLiquidation.ETHUSDT')) {
        lastAck.resolve(()=>socket.send(JSON.stringify(ack)));
      } else {
        socket.send(JSON.stringify(ack));
      }
      if(command.args.includes('allLiquidation.BTCUSDT')) socket.send(sample.ws.frames.trade.raw);
    });
  });
  const controller=new AbortController();
  const abort=setTimeout(()=>controller.abort(),3000);
  const stream=bybitAdapter({...bybitTransport,ws:'ws://127.0.0.1:'+address.port,
    symbolsPerSocket:1,subscriptionBatch:2}).subscribe(['BTCUSDT','ETHUSDT'],delivered.resolve,controller.signal);
  const failure=stream.done.then(reason=>{throw Error(reason);});
  try {
    const release=await Promise.race([lastAck.promise,failure]);
    const observed=await Promise.race([delivered.promise,failure]);
    let ready=false;
    void stream.ready.then(()=>{ready=true;},()=>{});
    await new Promise(resolve=>setImmediate(resolve));
    expect(ready).toBe(false);
    release();
    await stream.ready;
    expect(topics.sort((a,b)=>a[0].localeCompare(b[0]))).toEqual([
      ['publicTrade.BTCUSDT','tickers.BTCUSDT','allLiquidation.BTCUSDT'],
      ['publicTrade.ETHUSDT','tickers.ETHUSDT','allLiquidation.ETHUSDT'],
    ]);
    expect(observed).toMatchObject({kind:'trade',instrumentId:'bybit:usdt-perp:BTCUSDT'});
  } finally {
    stream.close();
    clearTimeout(abort);
    await new Promise<void>(resolve=>ws.close(()=>resolve()));
  }
});

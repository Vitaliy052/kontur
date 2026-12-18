import {once} from 'node:events';
import {expect,it} from 'vitest';
import {WebSocketServer} from 'ws';
import {ChartNetwork} from '../../apps/server/src/exchanges/chart-network.ts';
import {binanceAdapter,binanceTransport} from '../../apps/server/src/exchanges/binance/adapter.ts';
import {bybitAdapter,bybitTransport} from '../../apps/server/src/exchanges/bybit/adapter.ts';
import {StreamTraffic} from '../../apps/server/src/exchanges/stream-traffic.ts';

it('combines sockets in the same second and ages idle seconds out of the average',()=>{
  const streams=new StreamTraffic(100_000);
  streams.receive('binance',200,100_100);
  streams.receive('binance',100,100_200);
  streams.receive('bybit',50,100_800);
  streams.receive('bybit',90,101_100);
  expect(streams.snapshot(102_000)).toMatchObject({seconds:2,peak:350,peakAt:100_000,
    binance:{perSecond:150},bybit:{perSecond:70}});
  expect(streams.snapshot(161_000)).toMatchObject({seconds:60,peak:350,
    binance:{perSecond:0},bybit:{perSecond:1.5}});
  expect(streams.snapshot(180_000).bybit.perSecond).toBe(0);
});

it('separates compressed WS traffic from decoded trades, quotes and acknowledgements, including after close',async()=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0,perMessageDeflate:true});
  await once(server,'listening');
  const ws='ws://127.0.0.1:'+(server.address() as {port:number}).port;
  const control=new ChartNetwork();
  const trade=JSON.stringify({e:'aggTrade',s:'BTCUSDT',p:'10',q:'2',a:1,T:Date.now(),padding:'x'.repeat(5000)});
  const quote=JSON.stringify({topic:'tickers.BTCUSDT',type:'snapshot',ts:Date.now(),data:{symbol:'BTCUSDT',markPrice:'11',openInterest:'3'}});
  const ack=JSON.stringify({op:'subscribe',success:true,req_id:'1'});
  server.on('connection',(client,req)=>{
    if(req.url?.startsWith('/market'))client.send(trade);
    else client.once('message',()=>{client.send(ack);client.send(quote);});
  });
  const a=Promise.withResolvers<void>(),b=Promise.withResolvers<void>(),signal=AbortSignal.timeout(4000);
  const binance=binanceAdapter({...binanceTransport,ws:ws+'/market/stream'},control).subscribe(['BTCUSDT'],()=>a.resolve(),signal,true);
  const bybit=bybitAdapter({...bybitTransport,ws},control).subscribe(['BTCUSDT'],()=>b.resolve(),signal,true);
  try{
    await Promise.all([a.promise,b.promise,binance.ready,bybit.ready]);
    const report=control.stats().marketStream;
    expect(report).toMatchObject({connections:2,messages:3,bytes:trade.length+quote.length+ack.length});
    expect(report.binance).toMatchObject({active:1,trades:trade.length,quotes:0});
    expect(report.bybit).toMatchObject({active:1,trades:0,quotes:quote.length,other:ack.length});
    expect(report.binance.frameBytes).toBeGreaterThan(0);
    expect(report.binance.frameBytes).toBeLessThan(trade.length);
    expect(report.bybit.frameBytes).toBeGreaterThan(0);
    binance.close();bybit.close();
    expect(control.stats().marketStream.binance).toMatchObject({active:0,frameBytes:report.binance.frameBytes});
  }finally{binance.close();bybit.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

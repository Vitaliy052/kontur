import {once} from 'node:events';
import {expect,it,vi} from 'vitest';
import {WebSocketServer} from 'ws';
import {binanceAdapter,binanceTransport} from '../../apps/server/src/exchanges/binance/adapter.ts';
import {MarketMetrics} from '../../apps/server/src/ops/metrics.ts';

it('counts malformed frames, delivers subsequent trades and reconnects only on a burst',async()=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  const connected=once(server,'connection');
  const adapter=binanceAdapter({...binanceTransport,ws:'ws://127.0.0.1:'+port+'/market/stream'});
  const trade=Promise.withResolvers<unknown>(),metrics=new MarketMetrics();
  const stream=adapter.subscribe(['OPUSDT'],trade.resolve,new AbortController().signal,true,()=>metrics.badFrame('binance'));
  try{
    const [socket]=await connected;
    await stream.ready;
    socket.send('{');
    socket.send(JSON.stringify({e:'aggTrade',s:'OPUSDT',p:'0'}));
    socket.send(JSON.stringify({e:'aggTrade',s:'OPUSDT',p:'1',q:'2',a:1,T:Date.now()}));
    expect(await trade.promise).toMatchObject({kind:'trade'});
    expect(metrics.snapshot().binance.badFrames).toBe(2);
    for(let i=0;i<3;i++)socket.send('not JSON');
    expect(await stream.done).toContain('Серия');
    expect(metrics.snapshot().binance.badFrames).toBe(5);
  }finally{stream.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

it('keeps a quiet scoped stream alive on marks, then expires it on silence',async()=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  const connected=once(server,'connection');
  vi.useFakeTimers({toFake:['Date','setInterval','clearInterval']});
  const adapter=binanceAdapter({...binanceTransport,ws:'ws://127.0.0.1:'+port+'/market/stream'});
  const mark=Promise.withResolvers<unknown>();
  const stream=adapter.subscribe(['OPUSDT'],mark.resolve,new AbortController().signal,true);
  try{
    const [socket]=await connected;
    await stream.ready;
    await vi.advanceTimersByTimeAsync(40_000);
    socket.send(JSON.stringify({e:'markPriceUpdate',E:Date.now(),s:'OPUSDT',p:'1'}));
    expect(await mark.promise).toMatchObject({kind:'mark'});
    const ended=vi.fn();
    void stream.done.then(ended);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(ended).toHaveBeenCalledOnce();
  }finally{stream.close();vi.useRealTimers();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

it('subscribes through the market URL and receives a Chinese ticker trade without a command acknowledgement',async()=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  const connected=once(server,'connection');
  const adapter=binanceAdapter({...binanceTransport,ws:'ws://127.0.0.1:'+port+'/market/stream'});
  let received!:(event:unknown)=>void;
  const trade=new Promise(resolve=>{received=resolve;});
  const stream=adapter.subscribe(['BTCUSDT','龙虾USDT'],received,new AbortController().signal);
  void stream.ready.catch(()=>{});
  try{
    const [socket,request]=await connected;
    const url=new URL(request.url,'http://127.0.0.1');
    expect(url.searchParams.get('streams')).toBe('btcusdt@aggTrade/龙虾usdt@aggTrade/!forceOrder@arr/!markPrice@arr@1s');
    await stream.ready;
    const at=Date.now();
    socket.send(JSON.stringify({stream:'龙虾usdt@aggTrade',data:{e:'aggTrade',s:'龙虾USDT',p:'0.01',q:'1',a:17,T:at}}));
    expect(await trade).toMatchObject({kind:'trade',instrumentId:'binance:usdt-perp:龙虾USDT',price:'0.01'});
  }finally{
    stream.close();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

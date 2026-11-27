import {once} from 'node:events';
import {expect,it} from 'vitest';
import {WebSocketServer} from 'ws';
import {binanceAdapter,binanceTransport} from '../../apps/server/src/exchanges/binance/adapter.ts';

it('subscribes through the market URL and receives trades without a command acknowledgement',async()=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  const connected=once(server,'connection');
  const adapter=binanceAdapter({...binanceTransport,ws:'ws://127.0.0.1:'+port+'/market/stream'});
  let received!:(event:unknown)=>void;
  const trade=new Promise(resolve=>{received=resolve;});
  const stream=adapter.subscribe(['BTCUSDT'],received,new AbortController().signal);
  void stream.ready.catch(()=>{});
  try{
    const [socket,request]=await connected;
    const url=new URL(request.url,'http://127.0.0.1');
    expect(url.searchParams.get('streams')).toBe('btcusdt@aggTrade/!forceOrder@arr/!markPrice@arr@1s');
    await stream.ready;
    const at=Date.now();
    socket.send(JSON.stringify({stream:'btcusdt@aggTrade',data:{e:'aggTrade',s:'BTCUSDT',p:'100',q:'1',a:17,T:at}}));
    expect(await trade).toMatchObject({kind:'trade',instrumentId:'binance:usdt-perp:BTCUSDT',price:'100'});
  }finally{
    stream.close();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

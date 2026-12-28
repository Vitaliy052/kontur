import {expect,it} from 'vitest';
import {manageStream} from '../../apps/server/src/exchanges/handover.ts';
import type {MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';

const trade=(tradeId:string):MarketObservation=>({kind:'trade',instrumentId:'binance:usdt-perp:BTCUSDT',
  eventAt:1,receivedAt:1,tradeId,price:'1',qtyBase:'1',quoteTurnover:'1',quality:'complete',source:'aggTrade'});

it('rejects a replacement when its only trade expires while waiting for acknowledgement',async()=>{
  let now=1;
  const sockets:{accept:()=>void;send:(event:MarketObservation)=>void;closed:boolean}[]=[];
  const delivered:MarketObservation[]=[];
  const stream=manageStream((_symbols,send)=>{
    const ready=Promise.withResolvers<void>(),done=Promise.withResolvers<string>();
    const socket={accept:ready.resolve,send,closed:false};
    sockets.push(socket);
    return {ready:ready.promise,done:done.promise,close(){socket.closed=true;done.resolve('closed');}};
  },['BTCUSDT'],event=>delivered.push(event),event=>now-event.eventAt<=20000);
  try{
    sockets[0].accept();
    await stream.ready;
    let switches=0;
    const pending=stream.replace(['BTCUSDT'],()=>{switches++;});
    sockets[1].send(trade('initial'));
    now+=20001;
    sockets[1].accept();
    expect(await pending).toBe(false);
    expect(switches).toBe(0);
    expect(sockets[0].closed).toBe(false);
    expect(sockets[1].closed).toBe(true);
    sockets[0].send(trade('active'));
    expect(delivered).toEqual([trade('active')]);
  }finally{stream.close();}
});

it('keeps the old socket until the replacement is acknowledged and has a trade',async()=>{
  const sockets:{accept():void;deliver(event:MarketObservation):void;close():void;closed:boolean}[]=[];
  const delivered:MarketObservation[]=[];
  const stream=manageStream((_symbols,deliver)=>{
    let accept!:()=>void,finish!:(reason:string)=>void;
    const ready=new Promise<void>(resolve=>{accept=resolve;});
    const done=new Promise<string>(resolve=>{finish=resolve;});
    const socket={accept,deliver,closed:false,close(){this.closed=true;finish('closed');}};
    sockets.push(socket);
    return {ready,done,close:()=>socket.close()};
  },['BTCUSDT'],event=>delivered.push(event));
  try{
    sockets[0].accept();
    await stream.ready;
    const failed=stream.replace(['BTCUSDT','ETHUSDT'],()=>{throw Error('Replacement must not be activated');});
    sockets[1].close();
    expect(await failed).toBe(false);
    expect(sockets[0].closed).toBe(false);
    const switched=stream.replace(['BTCUSDT','ETHUSDT'],()=>{});
    sockets[0].deliver(trade('old'));
    sockets[2].accept();
    await Promise.resolve();
    expect(sockets[0].closed).toBe(false);
    sockets[2].deliver(trade('replacement'));
    expect(await switched).toBe(true);
    expect(sockets[0].closed).toBe(true);
    sockets[0].deliver(trade('obsolete'));
    sockets[2].deliver(trade('live'));
    expect(delivered).toEqual([trade('old'),trade('replacement'),trade('live')]);
  }finally{stream.close();}
});

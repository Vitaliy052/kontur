import {expect,it} from 'vitest';
import {manageStream} from '../../apps/server/src/exchanges/handover.ts';
import type {MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';

const trade=(tradeId:string):MarketObservation=>({kind:'trade',instrumentId:'binance:usdt-perp:BTCUSDT',
  eventAt:1,receivedAt:1,tradeId,price:'1',qtyBase:'1',quoteTurnover:'1',quality:'complete',source:'aggTrade'});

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

import {afterEach,expect,it,vi} from 'vitest';
import {pairedStream,pairCounters} from '../../apps/server/src/exchanges/binance/paired.ts';
import {binanceTrade} from '../../apps/server/src/exchanges/binance/normalize.ts';
import type {MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';

afterEach(()=>vi.useRealTimers());

function fixture(){
  vi.useFakeTimers();
  const stats=pairCounters(),controller=new AbortController(),deliver=vi.fn();
  const sockets:{send:(event:MarketObservation)=>void;close:()=>void}[]=[];
  const pair=pairedStream(send=>{
    const d=Promise.withResolvers<string>();
    const close=()=>d.resolve('disconnected');
    sockets.push({send,close});
    return {ready:Promise.resolve(),done:d.promise,close};
  },deliver,controller.signal,stats);
  const trade=(id:string,s='AAAUSDT')=>binanceTrade(
    '{"e":"aggTrade","s":"'+s+'","p":"100","q":"3","a":'+id+',"m":false,"T":'+Date.now()+'}',Date.now())!;
  return {sockets,pair,stats,controller,deliver,trade};
}

it('restores a single socket, ignores the old one and retains exact trade IDs per instrument',async()=>{
  const {sockets,pair,stats,controller,deliver,trade}=fixture();
  await pair.ready;
  const [a,b]=sockets;
  const x=trade('9007199254740992'),y=trade('9007199254740993');
  a.send(x);b.send(x);a.close();
  await vi.advanceTimersByTimeAsync(10);
  b.send(y);
  a.send(trade('99'));
  await vi.advanceTimersByTimeAsync(1500);
  expect(sockets).toHaveLength(3);
  sockets[2].send(y);
  sockets[2].send(trade('9007199254740993','BBBUSDT'));
  expect(stats).toMatchObject({covered:1,retries:1,trades:3,duplicates:2});
  expect(deliver.mock.calls.map(([t])=>t.tradeId)).toEqual([x.tradeId,y.tradeId,y.tradeId]);
  expect(x.tradeId).not.toBe(y.tradeId);
  b.close();
  await vi.advanceTimersByTimeAsync(1);
  controller.abort();
  await pair.done;
  await vi.advanceTimersByTimeAsync(60000);
  expect(sockets).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(0);
});

it('accounts for local clock lead in the effective five-second cutoff on both lanes',async()=>{
  const {sockets,pair,trade,deliver,stats,controller}=fixture();
  await pair.ready;
  const clockLead=1800;
  const delayed=(id:string,transit:number)=>({...trade(id),eventAt:Date.now()-clockLead-transit});
  sockets[0].send(delayed('1',3200));
  sockets[1].send(delayed('2',3201));
  expect(stats.late).toBe(1);
  expect(deliver).toHaveBeenCalledTimes(1);
  sockets[0].send(delayed('2',3100));
  expect(deliver).toHaveBeenCalledTimes(2);
  controller.abort();
});

it('does not mask loss with an unconfirmed spare that only receives quotes',async()=>{
  const {sockets,pair,trade}=fixture();
  await pair.ready;
  sockets[0].send(trade('1'));
  sockets[1].send({kind:'mark',price:'12',eventAt:Date.now(),receivedAt:Date.now(),instrumentId:'binance:usdt-perp:AAAUSDT'});
  sockets[0].close();
  expect(await pair.done).toBe('disconnected');
  expect(vi.getTimerCount()).toBe(0);
});

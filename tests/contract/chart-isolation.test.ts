import {it,expect} from 'vitest';
import {once} from 'node:events';
import WebSocket from 'ws';
import {createApp} from '../../apps/server/src/api/app.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import type {ServerMessage} from '../../packages/contracts/src/wire.ts';

it('retries only the failed chart and keeps the signal feed connected',async()=>{
  const origin='http://127.0.0.1', good='binance:usdt-perp:SOLUSDT',bad='binance:usdt-perp:INITUSDT';
  const reads:string[]=[],messages:ServerMessage[]=[];
  const app=createApp({origin,ownerHash:await hashPassword('test-long-owner-pass'),secureCookie:false,sessions:{
    saveSession:async()=>{},deleteSession:async()=>{},getSession:async()=>({expiresAt:Date.now()+60000,csrf:'test'}),
  },data:{
    bootstrap:async()=>{throw Error('unused');},feed:async()=>[],
    chart:async instrumentId=>{
      reads.push(instrumentId);
      if(instrumentId===bad&&reads.filter(id=>id===bad).length!==2)throw Error('temporary read error');
      return {instrumentId,bars:[],oi:[],liq:[],signals:[],status:'live'};
    },
  }});
  const address=await app.listen({host:'127.0.0.1',port:0});
  const ws=new WebSocket(address.replace('http:','ws:')+'/ws',{origin,headers:{cookie:'kontur_session='+'a'.repeat(64)}});
  try{
    ws.on('message',raw=>messages.push(JSON.parse(raw.toString())));
    await once(ws,'open');
    ws.send(JSON.stringify({type:'feed.subscribe',afterSeq:0}));
    ws.send(JSON.stringify({type:'chart.subscribe',ids:[good,bad],generation:1}));
    await expect.poll(()=>messages.filter(m=>m.type==='chart.snapshot').length,{timeout:4000}).toBe(2);
    expect(reads).toEqual([good,bad,bad]);
    ws.send(JSON.stringify({type:'chart.subscribe',ids:[bad],generation:2}));
    await expect.poll(()=>reads.length).toBe(4);
    ws.send(JSON.stringify({type:'chart.subscribe',ids:[good],generation:3}));
    await expect.poll(()=>messages.some(m=>m.type==='chart.snapshot'&&m.generation===3)).toBe(true);
    await new Promise(resolve=>setTimeout(resolve,1150));
    expect(reads).toEqual([good,bad,bad,bad,good]);
    app.publishPump('new');
    await expect.poll(()=>messages.some(m=>m.type==='pump.updated')).toBe(true);
    expect(ws.readyState).toBe(WebSocket.OPEN);
  }finally{ws.terminate();await app.close();}
},30000);

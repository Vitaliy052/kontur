import {it,expect} from 'vitest';
import {createApp} from '../../apps/server/src/api/app.ts';
import {registerFormationRoutes} from '../../apps/server/src/api/formations.ts';
import {FormationService} from '../../apps/server/src/market/formations/service.ts';

it('protects formation snapshots, restricts chart batches and reports warming coverage',async()=>{
  const id='binance:usdt-perp:BTCUSDT';
  const sessions={getSession:async()=>({csrf:'csrf',expiresAt:Date.now()+60000}),saveSession:async()=>{},deleteSession:async()=>{}};
  const app=createApp({origin:'https://kontur.test',secureCookie:true,sessions,ownerHash:'argon2id-v1$'+'0'.repeat(32)+'$'+'0'.repeat(64)});
  const service=new FormationService(async()=>{throw Error('unexpected history read');});
  service.start(id,Date.now());
  registerFormationRoutes(app,service);
  const url='/api/formations',headers={cookie:'kontur_session='+'a'.repeat(64)};
  try{
    expect((await app.inject({url})).statusCode).toBe(401);
    expect((await app.inject({url,headers})).json()).toMatchObject({items:[],trends:[],enabled:true,coverage:{binance:{ready:0,total:1}}});
    expect((await app.inject({url:url+'?day=10000000&quarter=50000&move=3&surge=1',headers})).statusCode).toBe(200);
    expect((await app.inject({url:url+'?surge=invalid',headers})).statusCode).toBe(400);
    expect((await app.inject({url:url+'?min=30&max=20',headers})).statusCode).toBe(400);
    expect((await app.inject({url:url+'?min=20&max=30&contacts=4&score=60&distance=0.3',headers})).statusCode).toBe(200);
    const bars=(ids:string)=>app.inject({url:url+'/bars?ids='+ids,headers});
    expect((await bars(id+','+id)).statusCode).toBe(400);
    expect((await bars('bad')).statusCode).toBe(400);
    expect((await bars(Array.from({length:10},(_,i)=>'binance:usdt-perp:A'+i+'USDT').join(','))).statusCode).toBe(400);
    expect((await bars('bybit:usdt-perp:ETHUSDT')).statusCode).toBe(404);
    service.observe({instrumentId:id,kind:'trade',source:'aggTrade',tradeId:'1',quality:'complete',
      eventAt:Date.now(),receivedAt:Date.now(),price:'120',qtyBase:'1',quoteTurnover:'120'});
    expect((await bars(id)).json().bars[id]).toMatchObject([{close:'120',final:false}]);
    const partial=await bars(id+',bybit:usdt-perp:ETHUSDT');
    expect(partial.statusCode).toBe(200);
    expect(Object.keys(partial.json().bars)).toEqual([id]);
    expect((await app.inject({url:url+'/bars?ids='+id})).statusCode).toBe(401);
  }finally{await app.close();}
});

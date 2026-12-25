import {afterEach,expect,it,vi} from 'vitest';
import {createApp} from '../../apps/server/src/api/app.ts';
import {registerVataga} from '../../apps/server/src/api/vataga.ts';

const origin='http://127.0.0.1:4178';
const headers={origin,cookie:'kontur_session='+'a'.repeat(64),'x-csrf-token':'test'};
const url='/api/vataga/open';
const send=vi.fn<typeof fetch>();
function setup(){
  const app=createApp({origin,secureCookie:false,ownerHash:'argon2id-v1$'+'0'.repeat(32)+'$'+'0'.repeat(64),
    sessions:{getSession:async()=>({csrf:'test',expiresAt:Date.now()+60_000}),saveSession:async()=>{},deleteSession:async()=>{}}});
  registerVataga(app,send);
  return app;
}
let app:ReturnType<typeof setup>;
afterEach(async()=>{send.mockReset();await app.close();});

it('allows only an authenticated CSRF-protected instrument change',async()=>{
  app=setup();
  const payload={instrumentId:'bybit:usdt-perp:BTCUSDT'};
  expect((await app.inject({method:'POST',url,payload})).statusCode).toBe(401);
  expect((await app.inject({method:'POST',url,payload,headers:{...headers,origin:'http://example.org'}})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url,payload,headers:{...headers,'x-csrf-token':'bad'}})).statusCode).toBe(403);
  for(const body of [{...payload,url:'http://example.org'},{instrumentId:'bybit:spot:BTCUSDT'},{instrumentId:'binance:usdt-perp:BTC/USDT'}]){
    expect((await app.inject({method:'POST',url,headers,payload:body})).statusCode).toBe(400);
  }
  for(const group of [0,19,1.5,'1','1/other',null]){
    expect((await app.inject({method:'POST',url,headers,payload:{...payload,group}})).statusCode).toBe(400);
  }
  expect(send).not.toHaveBeenCalled();
});

it.each(['Binance','Bybit'])('sends the exact %s ticker to the local terminal',async exchange=>{
  app=setup();
  send.mockResolvedValueOnce(Response.json({status:'ok'}));
  const instrumentId=exchange.toLowerCase()+':usdt-perp:1000PEPEUSDT';
  expect((await app.inject({method:'POST',url,headers,payload:{instrumentId}})).json()).toEqual({ok:true});
  expect(send).toHaveBeenCalledExactlyOnceWith('http://localhost:5005/api/open/kontur/'+exchange+'/F/1000PEPEUSDT/group/1',
    {method:'POST',redirect:'error',signal:expect.any(AbortSignal)});
});

it.each([1,2,3,4,5,12,18])('targets only group %i, without a broadcast fallback',async group=>{
  app=setup();
  send.mockResolvedValueOnce(new Response(null,{status:404}));
  const payload={instrumentId:'bybit:usdt-perp:ETHUSDT',group};
  expect((await app.inject({method:'POST',url,headers,payload})).statusCode).toBe(422);
  expect(send).toHaveBeenCalledExactlyOnceWith('http://localhost:5005/api/open/kontur/Bybit/F/ETHUSDT/group/'+group,expect.anything());
});

it('allows only one terminal command in flight across tabs',async()=>{
  app=setup();
  const started=Promise.withResolvers<void>();
  const response=Promise.withResolvers<Response>();
  send.mockImplementationOnce(()=>{started.resolve();return response.promise;});
  const open=()=>app.inject({method:'POST',url,headers,payload:{instrumentId:'bybit:usdt-perp:ETHUSDT'}});
  const first=open().then(result=>result.statusCode);
  await started.promise;
  expect((await open()).statusCode).toBe(409);
  response.resolve(Response.json({status:'ok'}));
  expect(await first).toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
});

it('does not retry, switch exchanges or report success on unconfirmed commands',async()=>{
  app=setup();
  const open=()=>app.inject({method:'POST',url,headers,payload:{instrumentId:'bybit:usdt-perp:ETHUSDT'}});
  send.mockResolvedValueOnce(new Response(null,{status:404})).mockResolvedValueOnce(Response.json({status:'error'}))
    .mockRejectedValueOnce(new DOMException('timeout','TimeoutError')).mockRejectedValueOnce(new Error('offline'));
  for(const status of [422,502,504,503])expect((await open()).statusCode).toBe(status);
  expect(send).toHaveBeenCalledTimes(4);
});

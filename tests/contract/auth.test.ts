import {afterEach, describe, expect, it} from 'vitest';
import {fileURLToPath} from 'node:url';
import {registerStatic} from '../../apps/server/src/api/static.ts';
import {createApp} from '../../apps/server/src/api/app.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import {barSchema} from '../../packages/contracts/src/market.ts';
import WebSocket from 'ws';

let app: ReturnType<typeof createApp> | undefined;
afterEach(async () => { await app?.close(); app=undefined; });

describe('private transport', () => {
  it('only exempts health, static reads and login from the session check',async()=>{
    const origin='http://127.0.0.1';
    app=createApp({origin,ownerHash:await hashPassword('test-long-owner-pass'),secureCookie:false});
    app.get('/private',async()=>({ok:true}));
    app.post('/health',async()=>({ok:true}));
    await registerStatic(app,fileURLToPath(new URL('../../apps/web/public/',import.meta.url)));

    for(const method of ['GET','HEAD'] as const) {
      for(const url of ['/health','/theme-init.js']) {
        expect((await app.inject({method,url})).statusCode,url).toBe(200);
      }
      for(const url of ['/api/session','/%61pi/session?x=1','/private']) {
        const response=await app.inject({method,url});
        expect(response.statusCode,url).toBe(401);
        expect(response.headers['cache-control']).toBe('no-store');
      }
    }
    for(const url of ['/%2561pi/session','/API/session','//api/session','/api//session','/api%2Fsession','/api/session/']) {
      expect([401,404],url).toContain((await app.inject(url)).statusCode);
    }
    expect((await app.inject({method:'POST',url:'/health'})).statusCode).toBe(401);
    expect((await app.inject({method:'POST',url:'/api/login'})).statusCode).toBe(403);
    expect((await app.inject({method:'POST',url:'/api/login',headers:{origin}})).statusCode).toBe(400);
  });
  it('checks session, Origin and CSRF before every mutation on a matched route',async()=>{
    const origin='http://127.0.0.1',cookie='kontur_session='+'a'.repeat(64);
    const session={expiresAt:Date.now()+60000,csrf:'test'};
    app=createApp({origin,ownerHash:await hashPassword('test-long-owner-pass'),secureCookie:false,sessions:{
      saveSession:async()=>{},deleteSession:async()=>{},getSession:async()=>session,
    }});
    const methods=['POST','PUT','PATCH','DELETE'] as const;
    let writes=0;
    app.route({method:[...methods],url:'/api/items/:id',handler:async()=>++writes});
    for(const method of methods) {
      const url='/%61pi/items/1';
      const send=async(headers:Record<string,string>)=>(await app!.inject({method,url,headers})).statusCode;
      const csrf={'x-csrf-token':session.csrf};
      expect(await send({origin,...csrf}),method).toBe(401);
      expect(await send({cookie,...csrf}),method).toBe(403);
      expect(await send({cookie,origin:'https://other.invalid',...csrf}),method).toBe(403);
      expect(await send({cookie,origin}),method).toBe(403);
      expect(await send({cookie,origin,'x-csrf-token':'fake'}),method).toBe(403);
      expect(await send({cookie,origin,...csrf}),method).toBe(200);
    }
    expect(writes).toBe(methods.length);
  });
  it('revokes an upgrade whose session lookup was already in flight during logout',async()=>{
    const origin='http://127.0.0.1',token='a'.repeat(64),session={expiresAt:Date.now()+60000,csrf:'test'};
    let release!:()=>void,started!:()=>void,calls=0;
    const gate=new Promise<void>(r=>{release=r;}),lookup=new Promise<void>(r=>{started=r;});
    app=createApp({origin,ownerHash:await hashPassword('test-long-owner-pass'),secureCookie:false,sessions:{
      saveSession:async()=>{},deleteSession:async()=>{},getSession:async()=>{
        if(++calls===1){started();await gate;}return session;
      },
    }});
    const url=await app.listen({host:'127.0.0.1',port:0});
    const ws=new WebSocket(url.replace('http:','ws:')+'/ws',{origin,headers:{cookie:'kontur_session='+token}});
    const outcome=new Promise<string>(resolve=>{
      ws.once('open',()=>resolve('opened'));ws.once('error',()=>resolve('denied'));
      ws.once('unexpected-response',(_request,response)=>{response.resume();resolve('denied');});
    });
    try{
      await lookup;
      const logout=await app.inject({method:'POST',url:'/api/logout',headers:{origin,cookie:'kontur_session='+token,'x-csrf-token':'test'}});
      expect(logout.statusCode).toBe(200);release();
      expect(await outcome).toBe('denied');
    }finally{release();ws.terminate();}
  });
  it('rejects unauthenticated bootstrap and WebSocket upgrades', async () => {
    app = createApp({origin:'http://127.0.0.1', ownerHash: await hashPassword('test-long-owner-pass'), secureCookie:false});
    expect((await app.inject('/api/bootstrap')).statusCode).toBe(401);
    const url = await app.listen({host:'127.0.0.1',port:0});
    const status = (path:string,origin='http://127.0.0.1') => new Promise<number>((resolve,reject) => {
      const client = new WebSocket(url.replace('http','ws')+path, {origin});
      client.on('unexpected-response', (_request, response) => { response.resume(); resolve(response.statusCode!); });
      client.on('open',()=>{client.terminate();resolve(101);});
      client.on('error',reject);
    });
    expect(await status('/ws')).toBe(401);
    expect(await status('/ws','https://other.invalid')).toBe(403);
    for(const path of ['/%77s','/%2577s','/WS','//ws','/%2Fws','/ws/','/ws?x=1']) {
      expect(await status(path),path).toBe(404);
    }
  });
  it('rejects unaligned or nondecimal candles at the schema boundary', () => {
    const bar = {openAt:180000,open:'20',high:'20',low:'20',close:'20',turnover:'0',quality:'complete',final:true,revision:1};
    expect(barSchema.safeParse(bar).success).toBe(true);
    expect(barSchema.safeParse({...bar,openAt:180001}).success).toBe(false);
    expect(barSchema.safeParse({...bar,turnover:'NaN'}).success).toBe(false);
  });
});

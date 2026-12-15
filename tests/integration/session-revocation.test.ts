import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {expect,it} from 'vitest';
import WebSocket from 'ws';
import {createApp} from '../../apps/server/src/api/app.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';

it('revokes cached sessions and open sockets from settings and from the CLI',async()=>{
  const {pool,schema}=await testDatabase('revoke');
  const password='session-test-only',origin='http://127.0.0.1';
  const app=createApp({origin,secureCookie:false,sessions:new Store(pool),ownerHash:await hashPassword(password)});
  const listener=await pool.connect();
  try {
    await listener.query('LISTEN kontur_sessions_revoked');
    listener.on('notification',()=>app.revokeAllSessions());
    const url=await app.listen({host:'127.0.0.1',port:0});
    async function login(){
      const response=await app.inject({method:'POST',url:'/api/login',headers:{origin},payload:{password}});
      expect(response.statusCode).toBe(200);
      const cookie=String(response.headers['set-cookie']).split(';')[0];
      return {origin,cookie,'x-csrf-token':response.json().csrf as string};
    }
    const read=async(headers:Record<string,string>)=>(await app.inject({url:'/api/session',headers})).statusCode;
    const first=await login(),second=await login();
    expect(await read(first)).toBe(200);
    expect(await read(second)).toBe(200);
    await app.inject({method:'POST',url:'/api/logout',headers:first});
    expect(await read(first)).toBe(401);
    expect(await read(second)).toBe(200);
    const third=await login();
    const ws=new WebSocket(url.replace('http:','ws:')+'/ws',{origin,headers:{cookie:second.cookie}});
    await once(ws,'open');
    const closed=once(ws,'close');
    expect((await app.inject({method:'POST',url:'/api/logout-all',headers:{origin,cookie:third.cookie}})).statusCode).toBe(403);
    expect(await read(second)).toBe(200);
    const logout=await app.inject({method:'POST',url:'/api/logout-all',headers:third});
    expect(logout.statusCode).toBe(200);
    expect(logout.headers['set-cookie']).toContain('Max-Age=0');
    expect((await closed)[0]).toBe(1008);
    expect(await read(second)).toBe(401);
    expect(await read(third)).toBe(401);

    const fourth=await login();
    expect(await read(fourth)).toBe(200);
    const notified=once(listener,'notification');
    const connection=new URL(process.env.TEST_DATABASE_URL!);
    connection.searchParams.set('options','-c search_path='+schema);
    const {stdout}=await promisify(execFile)(process.execPath,['apps/server/src/auth/revoke-sessions.ts'],{
      env:{...process.env,DATABASE_URL:connection.href},windowsHide:true,
    });
    expect(stdout.trim()).toMatch(/1$/);
    expect((await notified)[0].channel).toBe('kontur_sessions_revoked');
    expect(await read(fourth)).toBe(401);
  } finally {
    listener.release(true);
    await app.close();
    await pool.end();
  }
},20000);

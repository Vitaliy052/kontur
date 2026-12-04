import {expect,it} from 'vitest';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {createApp} from '../../apps/server/src/api/app.ts';
import {registerOwnerRoutes} from '../../apps/server/src/api/owner.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';

it('persists independent grid venues and rejects a stale workspace version without losing owner fields',async()=>{
  const {pool}=await testDatabase('workspace_market');
  const store=new Store(pool),origin='http://127.0.0.1';
  const app=createApp({origin,ownerHash:await hashPassword('workspace-market-test'),secureCookie:false,sessions:store});
  const engine=new Engine(store,await store.currentSettings(),app);
  registerOwnerRoutes(app,store,engine);
  try {
    const login=await app.inject({method:'POST',url:'/api/login',headers:{origin},payload:{password:'workspace-market-test'}});
    const headers={origin,cookie:String(login.headers['set-cookie']).split(';')[0],'x-csrf-token':login.json().csrf};
    const initial=await store.workspace();
    const value={...initial.value,size:4,pins:['binance:usdt-perp:BTCUSDT'],exchanges:['bybit'],marketExchanges:['binance']};
    const save=()=>app.inject({method:'PUT',url:'/api/workspace',headers,payload:{expectedVersion:initial.version,value}});
    const responses=await Promise.all([save(),save()]);
    expect(responses.map(response=>response.statusCode).sort()).toEqual([200,409]);
    const stored=(await app.inject({url:'/api/workspace',headers})).json();
    expect(stored).toEqual({version:initial.version+1,value});
    expect((await store.currentSettings()).value.exchanges).toEqual(['binance','bybit']);
    const invalid=await app.inject({method:'PUT',url:'/api/workspace',headers,
      payload:{expectedVersion:stored.version,value:{...value,marketExchanges:[]}}});
    expect(invalid.statusCode).toBe(400);
    expect(await store.workspace()).toEqual(stored);
  }finally{engine.clearOutput();await app.close();await pool.end();}
});

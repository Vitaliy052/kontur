import {afterAll,beforeAll,expect,it} from 'vitest';
import {Pool} from 'pg';
import {migrate} from '../../apps/server/src/storage/migrate.ts';
import {registerOwnerRoutes} from '../../apps/server/src/api/owner.ts';

const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL});
beforeAll(async()=>{if(!process.env.TEST_DATABASE_URL) throw Error('Set TEST_DATABASE_URL');await migrate(pool);});
afterAll(async()=>await pool.end());
it('returns 409 for a competing versioned save and keeps existing work',async()=>{
  const {createApp}=await import('../../apps/server/src/api/app.ts');
  const {Store}=await import('../../apps/server/src/storage/store.ts');
  const {Engine}=await import('../../apps/server/src/market/engine.ts');
  const {hashPassword}=await import('../../apps/server/src/auth/hash.ts');
  const store=new Store(pool);
  const origin='http://127.0.0.1';
  const app=createApp({origin,ownerHash:await hashPassword('settings-owner-test'),secureCookie:false,sessions:store});
  const engine=new Engine(store,await store.currentSettings(),app);
  registerOwnerRoutes(app,store,engine);
  try{
    const login=await app.inject({method:'POST',url:'/api/login',headers:{origin},payload:{password:'settings-owner-test'}});
    const headers={origin,cookie:String(login.headers['set-cookie']).split(';')[0],'x-csrf-token':login.json().csrf};
    const snapshot=(await app.inject({url:'/api/settings',headers})).json();
    const save=()=>app.inject({method:'PUT',url:'/api/settings',headers,payload:{expectedVersion:snapshot.version,value:snapshot.value}});
    const responses=await Promise.all([save(),save()]);
    expect(responses.map(r=>r.statusCode).sort()).toEqual([200,409]);
    expect(engine.settings.version).toBe(snapshot.version+1);
  } finally{await app.close();}
});

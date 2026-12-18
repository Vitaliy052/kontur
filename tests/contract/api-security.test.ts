import {afterEach,expect,it,vi} from 'vitest';
import {createApp} from '../../apps/server/src/api/app.ts';
import {ChartNetwork,registerChartNetwork} from '../../apps/server/src/exchanges/chart-network.ts';
import {checkPassword} from '../../apps/server/src/auth/hash.ts';
import {LoginLimit} from '../../apps/server/src/auth/login-limit.ts';
import {setTimeout as delay} from 'node:timers/promises';

vi.mock('node:timers/promises',async importOriginal=>({
  ...await importOriginal<typeof import('node:timers/promises')>(),
  setTimeout:vi.fn(async()=>{}),
}));
vi.mock('../../apps/server/src/auth/hash.ts',async importOriginal=>({
  ...await importOriginal<typeof import('../../apps/server/src/auth/hash.ts')>(),
  checkPassword:vi.fn(async(password:string)=>password==='correct'),
}));

const origin='https://kontur.test',proxy='172.30.247.2';
const ownerHash='argon2id-v1$'+'0'.repeat(32)+'$'+'0'.repeat(64);
const cookie='kontur_session='+'a'.repeat(64);
const session={csrf:'csrf-canary',expiresAt:Date.now()+3600_000};
const sessions={getSession:vi.fn(async()=>session),saveSession:async()=>{},deleteSession:async()=>{}};
let app:ReturnType<typeof createApp>;
const logs:string[]=[];
function setup(){
  app=createApp({origin,secureCookie:true,ownerHash,sessions,trustedProxyIp:proxy,logStream:{write:line=>logs.push(line)}});
}
afterEach(async()=>{
  await app?.close();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  logs.length=0;
});

it('authenticates and bounds local chart layers and cannot expand the mini-chart budget',async()=>{
  const instrumentId='binance:usdt-perp:ETHUSDT';
  const layers=vi.fn(async()=>({instrumentId,signals:[],oi:[],liq:[],gaps:[]}));
  const chart=vi.fn(async()=>({instrumentId,signals:[],oi:[],liq:[],bars:[],status:'ok'}));
  app=createApp({origin,secureCookie:true,ownerHash,sessions,data:{
    bootstrap:async()=>{throw Error('unused');},feed:async()=>[],chart,chartArchive:chart,chartLayers:layers,
  }});
  const headers={cookie,origin};
  const url='/api/chart-layers?instrumentId='+instrumentId+'&frame=1m&from=60000&before=';
  expect((await app.inject(url+'120000')).statusCode).toBe(401);
  for(const end of ['60000','9999999999','NaN','120000&bogus=1'])
    expect((await app.inject({url:url+end,headers})).statusCode).toBe(400);
  expect(layers).not.toHaveBeenCalled();
  expect((await app.inject({url:url+'120000&panels=0',headers})).statusCode).toBe(200);
  expect(layers).toHaveBeenCalledExactlyOnceWith(instrumentId,'1m',60000,120000,false);
  const mini='/api/chart?instrumentId='+instrumentId+'&archive=1&mode=mini&frame=5m&limit=';
  expect((await app.inject({url:mini+'69',headers})).statusCode).toBe(400);
  expect(chart).not.toHaveBeenCalled();
  expect((await app.inject({url:mini+'68',headers})).statusCode).toBe(200);
  expect(chart).toHaveBeenCalledWith(instrumentId,undefined,68,expect.objectContaining({mode:'mini'}));
});

it('protects diagnostics and restricts the immediate chart pause to authenticated same-origin mutations',async()=>{
  setup();
  const control=new ChartNetwork();
  registerChartNetwork(app,control);
  const url='/api/chart-network',method='PUT',payload={localOnly:true};
  expect((await app.inject({url})).statusCode).toBe(401);
  expect((await app.inject({url,method,payload,headers:{cookie,origin}})).statusCode).toBe(403);
  const headers={cookie,origin,'x-csrf-token':session.csrf};
  expect((await app.inject({url,method,headers,payload:{localOnly:'yes'}})).statusCode).toBe(400);
  expect(control.signal.aborted).toBe(false);
  expect((await app.inject({url,method,headers,payload})).json().localOnly).toBe(true);
  expect((await app.inject({url,headers})).json().localOnly).toBe(true);
});

it('limits by the address forwarded by Caddy and resets on success and timeout',async()=>{
  setup();
  const login=(ip:string,password='wrong')=>app.inject({method:'POST',url:'/api/login',remoteAddress:proxy,
    headers:{origin,'x-forwarded-for':ip},payload:{password}});
  const a='192.0.2.1',b='192.0.2.2';
  for(let i=0;i<5;i++) expect((await login(a)).statusCode).toBe(401);
  const limited=await login(a,'correct');
  expect(limited.statusCode).toBe(429);
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  expect(checkPassword).toHaveBeenCalledTimes(5);
  expect((await login(b,'correct')).statusCode).toBe(200);
  expect(vi.mocked(delay).mock.calls.map(call=>call[0])).toEqual([250,500,1000]);
  expect((await login(a)).statusCode).toBe(429);
  for(let i=0;i<6;i++) expect((await login(b,'correct')).statusCode).toBe(200);
  expect(delay).toHaveBeenCalledTimes(3);
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(Date.now()+60_001);
  expect((await login(a,'correct')).statusCode).toBe(200);
});

it('queues a third address while two hashes run and bounds parallel work per IP',async()=>{
  const limit=new LoginLimit();
  const gate=Promise.withResolvers<boolean>();
  vi.mocked(checkPassword).mockReturnValueOnce(gate.promise).mockReturnValueOnce(gate.promise);
  const work=['192.0.2.1','192.0.2.2','192.0.2.3'].map(ip=>limit.verify(ip,'correct',ownerHash));
  expect(await limit.verify('192.0.2.1','correct',ownerHash)).toEqual({retryAfter:1});
  expect(checkPassword).toHaveBeenCalledTimes(2);
  gate.resolve(true);
  expect(await Promise.all(work)).toEqual([true,true,true]);
});

it('ignores forwarding headers from a direct client and logs no credentials even at debug',async()=>{
  vi.stubEnv('LOG_LEVEL','debug');
  setup();
  expect(app.log.level).toBe('debug');
  const remoteAddress='192.0.2.4';
  await app.inject({method:'POST',url:'/api/login?token=url-canary',remoteAddress,payload:{password:'password-canary'},
    headers:{origin,cookie,'x-forwarded-for':'192.0.2.5','x-csrf-token':session.csrf,authorization:'Bearer auth-canary'}});
  expect(logs.map(line=>JSON.parse(line))).toContainEqual(expect.objectContaining({level:40,status:401,ip:remoteAddress}));
  expect(logs.join('')).not.toMatch(/canary|kontur_session|a{64}/);
});

it('keeps diagnostic frames in the log and returns only a generic 500, preserving client errors',async()=>{
  setup();
  app.get('/failure',async()=>{throw Object.assign(Error('internal-canary'),{code:'EIO',detail:'detail-canary'});});
  app.get('/conflict',async()=>{throw Object.assign(Error('Конфликт версий'),{statusCode:409});});
  const response=await app.inject({url:'/failure',headers:{cookie}});
  expect(response.statusCode).toBe(500);
  expect(response.json()).toEqual({error:'Внутренняя ошибка сервера'});
  const log=logs.map(line=>JSON.parse(line)).find(entry=>entry.status===500);
  expect(log).toMatchObject({level:50,route:'/failure',err:{code:'EIO',stack:expect.stringContaining('api-security.test.ts')}});
  expect(logs.join('')).not.toMatch(/canary|kontur_session|a{64}/);
  const conflict=await app.inject({url:'/conflict',headers:{cookie}});
  expect(conflict.statusCode).toBe(409);
  expect(conflict.json().message).toBe('Конфликт версий');
});

it('bounds cached session checks by both TTL and absolute expiry',async()=>{
  setup();
  vi.useFakeTimers({toFake:['Date']});
  const now=Date.now();
  const read=async()=> (await app.inject({url:'/api/session',headers:{cookie}})).statusCode;
  expect(await read()).toBe(200);
  expect(await read()).toBe(200);
  expect(sessions.getSession).toHaveBeenCalledTimes(1);
  vi.setSystemTime(now+2001);
  sessions.getSession.mockResolvedValueOnce({...session,expiresAt:now+2100});
  expect(await read()).toBe(200);
  expect(sessions.getSession).toHaveBeenCalledTimes(2);
  vi.setSystemTime(now+2100);
  sessions.getSession.mockResolvedValueOnce({...session,expiresAt:now+2100});
  expect(await read()).toBe(401);
});

it('invalidates in-flight reads only for the session being revoked',async()=>{
  setup();
  const gate=Promise.withResolvers<typeof session>();
  const started=Promise.withResolvers<void>();
  sessions.getSession.mockImplementationOnce(()=>gate.promise).mockImplementationOnce(()=>{
    started.resolve();
    return gate.promise;
  });
  const read=(value:string)=>app.inject({url:'/api/session',headers:{cookie:value}}).then(r=>r.statusCode);
  const first=read(cookie),second=read('kontur_session='+'b'.repeat(64));
  await started.promise;
  const response=await app.inject({method:'POST',url:'/api/logout',headers:{cookie,origin,'x-csrf-token':session.csrf}});
  gate.resolve(session);
  expect(response.statusCode).toBe(200);
  expect(await first).toBe(401);
  expect(await second).toBe(200);
});

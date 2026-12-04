import {expect,it} from 'vitest';
import {registerPriceAlertRoutes} from '../../apps/server/src/price-alerts/routes.ts';
import {createApp} from '../../apps/server/src/api/app.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import {PriceAlertService} from '../../apps/server/src/price-alerts/service.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
it('protects price level routes with session/CSRF and validates exact input',async()=>{
 const {pool}=await testDatabase('price_http');const service=new PriceAlertService(pool);await service.recover();
 const origin='http://127.0.0.1',headers={origin,cookie:'kontur_session='+'a'.repeat(64),'x-csrf-token':'test'};
 const app=createApp({origin,ownerHash:await hashPassword('test-password'),secureCookie:false,sessions:{saveSession:async()=>{},getSession:async()=>({expiresAt:Date.now()+60000,csrf:'test'}),deleteSession:async()=>{}}});
 registerPriceAlertRoutes(app,service);
 try{
 expect((await app.inject('/api/price-alerts')).statusCode).toBe(401);
 expect((await app.inject({method:'POST',url:'/api/price-alerts',headers:{cookie:headers.cookie},payload:{instrumentId:'binance:usdt-perp:BTCUSDT',price:'100'}})).statusCode).toBe(403);
 expect((await app.inject({method:'POST',url:'/api/price-alerts',headers,payload:{instrumentId:'bad',price:'NaN'}})).statusCode).toBe(400);
 const result=await app.inject({method:'POST',url:'/api/price-alerts',headers,payload:{instrumentId:'binance:usdt-perp:BTCUSDT',price:'100'}});expect(result.statusCode).toBe(201);
 const alert=result.json();expect((await app.inject({method:'PATCH',url:'/api/price-alerts/'+alert.id,headers,payload:{expectedVersion:1,price:'101'}})).statusCode).toBe(200);
 expect((await app.inject({method:'DELETE',url:'/api/price-alerts/'+alert.id,headers,payload:{expectedVersion:1}})).statusCode).toBe(409);
 expect((await app.inject({method:'DELETE',url:'/api/price-alerts/'+alert.id,headers,payload:{expectedVersion:2}})).statusCode).toBe(200);
 }finally{await app.close();await pool.end();}
},20000);
it('observes price alerts before state and screener filters, resets on drop and gaps',async()=>{
 const {pool}=await testDatabase('price_engine'),service=new PriceAlertService(pool);const store=new Store(pool);
 const engine=new Engine(store,await store.currentSettings(),{publishBar(){},publishSignal(){},publishStatus(){}});engine.priceAlerts=service;
 try{
 const instrumentId='binance:usdt-perp:BTCUSDT';const alert=await service.create({instrumentId,price:'100'});
 const trade=(price:string,eventAt:number)=>({kind:'trade' as const,instrumentId,price,eventAt,receivedAt:eventAt,tradeId:String(eventAt),source:'aggTrade' as const,quality:'complete' as const,qtyBase:'1',quoteTurnover:price});
 await engine.observe(trade('99',1));engine.reset('binance',2);await engine.observe(trade('101',3));
 expect((await service.snapshot()).events).toHaveLength(0);
 engine.drop(instrumentId);await engine.observe(trade('99',4));expect((await service.snapshot()).events).toHaveLength(0);
 await engine.observe(trade('100',5));expect((await service.snapshot()).events).toHaveLength(1);
 expect((await service.snapshot()).alerts[0].id).toBe(alert.id);
 }finally{engine.clearOutput();await pool.end();}
},20000);

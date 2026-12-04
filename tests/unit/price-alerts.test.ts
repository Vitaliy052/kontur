import {expect,it,vi} from 'vitest';
import {PriceAlertService} from '../../apps/server/src/price-alerts/service.ts';
import type {Pool} from 'pg';
import type {Trade} from '../../packages/contracts/src/market.ts';
it('does not access PostgreSQL for non-crossing trades and unrelated instruments',async()=>{
 const alert={id:'a',version:1,instrument_id:'binance:usdt-perp:BTCUSDT',price:'100',enabled:true,telegram:false,created_at:'0',triggered_at:null};
 const query=vi.fn().mockResolvedValue({rows:[alert]});const connect=vi.fn();
 const service=new PriceAlertService({query,connect} as unknown as Pool);await service.recover();query.mockClear();
 const trade:Trade={kind:'trade',instrumentId:alert.instrument_id,price:'90',eventAt:1,receivedAt:1,tradeId:'1',source:'aggTrade',quality:'complete',qtyBase:'1',quoteTurnover:'90'};
 for(let i=1;i<=2000;i++)await service.observe({...trade,eventAt:i,tradeId:String(i),price:String(90+i%5)});
 await service.observe({...trade,instrumentId:'bybit:usdt-perp:BTCUSDT'});
 expect(query).not.toHaveBeenCalled();expect(connect).not.toHaveBeenCalled();
});

import type {Pool} from 'pg';
import type {createApp} from '../api/app.ts';
import type {Engine} from '../market/engine.ts';
import {PriceAlertService} from './service.ts';
import type {AlertRecovery} from './recovery.ts';
import {registerPriceAlertRoutes} from './routes.ts';
import {TelegramService} from '../telegram/service.ts';
import {registerTelegramRoutes} from '../telegram/routes.ts';

export async function installPriceAlertServices(app:ReturnType<typeof createApp>,engine:Engine,pool:Pool,token?:string,recovery?:AlertRecovery){
  const telegram=new TelegramService(pool,token,{recovery});
  await telegram.initialize();
  const priceAlerts=new PriceAlertService(pool,{
    event(event){telegram.notifyDelivery();app.publishPriceAlert(event);},
    change:app.publishPriceAlertChange,
  },()=>telegram.destinationBinding(),recovery,engine.store.crossingPool);
  await priceAlerts.recover();
  engine.priceAlerts=priceAlerts;
  registerPriceAlertRoutes(app,priceAlerts);
  registerTelegramRoutes(app,telegram);
  return {priceAlerts,telegram};
}

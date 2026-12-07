import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';

test('BTC guard shows paused venue and saves configurable thresholds with the settings version',async({page})=>{
  const at=Date.now(),config={enabled:true,percent:'1',windowSec:60,pauseSec:180};
  let settings={version:1,effectiveAt:at,value:{...profile,btcGuard:config}},saved:unknown;
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{if(JSON.parse(String(raw)).type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));}));
  await page.route('**/api/**',route=>{
    const u=new URL(route.request().url());
    switch(u.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'guard-ui'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings,workspace:{version:1,value:{pins:[],size:9,exchanges:['binance']}},sources:{},signals:[]}});
      case '/api/btc-guard':return route.fulfill({json:{config:settings.value.btcGuard,exchanges:{binance:{state:'paused',changePercent:-1.14,pausedUntil:at+180000,suppressed:15,updatedAt:at},bybit:{state:'ready',changePercent:.12,pausedUntil:null,suppressed:0,updatedAt:at}}}});
      case '/api/settings':{
        const body=route.request().postDataJSON();expect(body.expectedVersion).toBe(1);saved=body.value.btcGuard;
        settings={version:2,effectiveAt:at+1,value:body.value};return route.fulfill({json:settings});
      }
      case '/api/price-alerts':return route.fulfill({json:{alerts:[],events:[],cursor:0}});
      case '/api/telegram':return route.fulfill({json:{configured:false,connected:false,pending:0,failed:0}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  const status=page.locator('.btc-guard-status');await expect(status).toContainText('пауза');
  await status.locator('summary').click();await expect(status).toContainText('Binance');await expect(status).toContainText('15');
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Сигналы',exact:true}).click();
  await expect(page.getByLabel('Защита по движению BTC', {exact:true})).toBeChecked();
  await page.getByLabel('Движение BTC, %').fill('1.5');
  await page.getByLabel('Окно движения BTC, с').fill('90');
  await page.getByLabel('Пауза сигналов альткоинов, с').fill('240');
  await page.getByRole('button',{name:'Сохранить настройки',exact:true}).click();
  await expect(page.locator('.settings-actions').getByRole('status')).toContainText('Сохранена версия 2');
  expect(saved).toEqual({enabled:true,percent:'1.5',windowSec:90,pauseSec:240});
});

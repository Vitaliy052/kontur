import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Chart} from '../../packages/contracts/src/wire.ts';

const id='binance:usdt-perp:RETRYUSDT';
const snapshot={cursor:7,settings:{version:1,effectiveAt:Date.now(),value:profile},
  workspace:{version:1,value:{pins:[id],size:4,exchanges:['binance','bybit']}},signals:[],sources:{}};
const chart:Chart={instrumentId:id,bars:[],signals:[],oi:[],liq:[],status:'Наблюдение',history:{nextBefore:null}};

test('recovers bootstrap after a transient failure and starts the feed at the recovered cursor',async({page})=>{
  const pageErrors:string[]=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  let attempts=0;
  const subscriptions:number[]=[];
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='feed.subscribe')subscriptions.push(message.afterSeq);
  }));
  await page.route('**/api/**',route=>{
    switch(new URL(route.request().url()).pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return ++attempts===1?route.fulfill({status:503,json:{error:'Временно недоступен'}}):
        route.fulfill({json:snapshot});
      case '/api/chart':return route.fulfill({json:chart});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText('Временно недоступен');
  await expect(page.getByTestId('signal-card')).toContainText('RETRYUSDT',{timeout:6000});
  await expect.poll(()=>subscriptions).toEqual([7]);
  expect(attempts).toBe(2);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test('expired bootstrap session returns to login without retrying',async({page})=>{
  let attempts=0;
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/session')return route.fulfill({json:{csrf:'test'}});
    if(path==='/api/bootstrap')attempts++;
    return route.fulfill({status:401,json:{error:'Unauthorized'}});
  });
  await page.goto('/');
  await expect(page.getByLabel('Пароль владельца')).toBeVisible();
  await page.waitForTimeout(1700);
  expect(attempts).toBe(1);
});

test('cancels bootstrap retries when the user signs out during recovery',async({page})=>{
  let attempts=0;
  await page.route('**/api/**',route=>{
    switch(new URL(route.request().url()).pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/logout':return route.fulfill({status:204});
      default:attempts++;return route.fulfill({status:503,json:{error:'Временно недоступен'}});
    }
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText('Временно недоступен');
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Account',exact:true}).click();
  await page.getByRole('button',{name:'Выйти',exact:true}).click();
  await expect(page.getByLabel('Пароль владельца')).toBeVisible();
  const before=attempts;
  await page.waitForTimeout(1700);
  expect(attempts).toBe(before);
});

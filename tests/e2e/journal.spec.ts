import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {template} from '../../apps/web/src/features/journal/csv.ts';

test('closed trades, drilldown, notes and private PNG reports',async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    if(JSON.parse(String(raw)).type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
  }));
  await page.route('**/api/**',route=>{
    switch(new URL(route.request().url()).pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:Date.now(),value:profile},
        workspace:{version:1,value:{pins:[],size:9,exchanges:['bybit']}},signals:[],sources:{}}});
      case '/api/journal':return route.fulfill({json:{configured:true,accounts:[],trades:[]}});
      case '/api/chart':return route.fulfill({json:{bars:[],signals:[],liq:[],oi:[]}});
      default:return route.fulfill({json:[]});
    }
  });
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.goto('/');
  await button('Дневник').click();
  const csv=[template,'bybit,SOLUSDT,long,2026-03-01T04:30:00Z,2026-03-01T04:50:00Z,50,53,4,1,1,a',
    'binance,ETHUSDT,short,2026-03-02T03:30:00Z,2026-03-02T04:30:00Z,3000,3005,1,1,0,b'].join('\n');
  await page.getByLabel('CSV со сделками').setInputFiles({name:'trades.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
  await button('Импортировать (2)').click();
  await expect(page.locator('.j-metrics').first()).toContainText('+6');
  await page.getByLabel('Депозит на начало периода').fill('1000');
  await expect(page.locator('.j-metrics').first()).toContainText('+0,6%');
  async function checkReport(){
    const report=page.getByRole('dialog',{name:'Отчёт PNG'});
    await expect(report.getByRole('checkbox')).toBeChecked();
    await expect(report.locator('canvas')).toBeVisible();
    const download=page.waitForEvent('download');
    await button('Скачать PNG').click();
    expect((await download).suggestedFilename()).toMatch(/\.png$/);
    await report.getByRole('button',{name:'Закрыть'}).click();
  }
  await button('Отчёт PNG').click();await checkReport();
  await button('Календарь').click();
  await button('Календарь PNG').click();await checkReport();
  await page.locator('button.j-cell').first().click();
  await button('SOLUSDT').click();
  await button('PNG сделки').click();await checkReport();
  await page.getByLabel('Метки через запятую').fill('Пробой');
  await button('Сохранить').click();
  await button('Аналитика').click();
  await button('PNG').first().click();await checkReport();
  await page.reload();await button('Дневник').click();
  await expect(page.locator('.j-click').filter({hasText:'Пробой'})).toHaveCount(1);
  await page.getByLabel('Направление',{exact:true}).selectOption('short');
  await expect(page.locator('.j-click')).toHaveCount(1);
  await expect(page.locator('.j-click')).toContainText('ETHUSDT');
  expect(errors).toEqual([]);
});

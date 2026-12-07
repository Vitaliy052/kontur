import {expect,test} from '@playwright/test';
import type {Page} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';

const values=[
  ['HIGH',7,300000,12,2],['LINK',-0.72,508000,3.8,1.8],
  ['ETH',0.7,2700000,4.1,1.7],['EDGE',-5,250000,10,1.5],['EMPTY',null,null,null,null],
] as const;
async function setup(page:Page,theme:'dark'|'light') {
  await page.setViewportSize({width:1600,height:1000});
  await page.addInitScript(theme=>localStorage.setItem('kontur.theme',theme),theme);
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    switch(new URL(route.request().url()).pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:0,value:profile},sources:{},signals:[],
        workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}}}});
      case '/api/watchlist':return route.fulfill({json:values.map(([symbol,priceChange24h,trades24h,volatility24h,natr5m])=>({
        id:'binance:usdt-perp:'+symbol+'USDT',exchange:'binance',symbol:symbol+'USDT',turnover24h:'10000000',priceChange24h,trades24h,volatility24h,natr5m}))});
      case '/api/chart':return route.fulfill({json:{instrumentId:'binance:usdt-perp:HIGHUSDT',signals:[],bars:[],oi:[],liq:[],status:'Наблюдение',history:{nextBefore:null,asOf:0}}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByRole('navigation',{name:'Разделы',exact:true}).getByRole('button',{name:'Список наблюдения',exact:true}).click();
}

for(const theme of ['dark','light'] as const)test(`independent metric brightness preserves rows, direction and saved settings in ${theme} theme`,async({page})=>{
  await setup(page,theme);
  const watch=page.getByRole('region',{name:'Список наблюдения'});
  const rows=watch.locator('tbody tr');
  const row=(symbol:string)=>rows.filter({has:page.locator('.watch-ticker',{hasText:symbol})});
  await expect(rows).toHaveCount(5);
  const tickers=()=>watch.locator('tbody .watch-ticker').allTextContents();
  const original=await tickers();
  await watch.getByRole('button',{name:'Настройки списка наблюдения',exact:true}).click();
  const toggle=watch.getByRole('checkbox',{name:'Приглушать слабые показатели'});
  await expect(toggle).toBeChecked();
  await expect(row('LINK').locator('td.attention-dim')).toHaveCount(2);
  await expect(row('ETH').locator('td.attention-dim')).toHaveCount(2);
  await expect(row('EDGE').locator('td.attention-dim')).toHaveCount(0);
  await expect(row('EMPTY').locator('td.attention-dim')).toHaveCount(4);
  await expect(row('EMPTY').locator('td.positive,td.negative')).toHaveCount(0);
  const linkChange=row('LINK').locator('td').nth(2);
  const ethChange=row('ETH').locator('td').nth(2);
  await expect(linkChange).toHaveClass(/negative/);
  await expect(ethChange).toHaveClass(/positive/);
  await expect(linkChange).toHaveCSS('opacity','1');
  const dimColor=await linkChange.evaluate(el=>getComputedStyle(el).color);
  const tickerColor=await row('LINK').locator('.watch-ticker').evaluate(el=>getComputedStyle(el).color);
  await watch.locator('.watch-sidebar').screenshot({path:`output/tooltips-watchlist-focus/watchlist-attention-product-${theme}.png`});
  const threshold=watch.getByRole('spinbutton',{name:'Изменение 24 ч по модулю, %'});
  await threshold.fill('0.5');
  await expect(linkChange).not.toHaveClass(/attention-dim/);
  expect(await linkChange.evaluate(el=>getComputedStyle(el).color)).not.toBe(dimColor);
  await expect(ethChange).not.toHaveClass(/attention-dim/);
  await threshold.fill('-2');
  await threshold.blur();
  await expect(threshold).toHaveValue('0.5');
  expect(await tickers()).toEqual(original);
  await toggle.uncheck();
  await expect(watch.locator('td.attention-dim')).toHaveCount(0);
  expect(await row('LINK').locator('.watch-ticker').evaluate(el=>getComputedStyle(el).color)).toBe(tickerColor);
  await page.keyboard.press('Escape');
  await expect(watch.getByRole('dialog',{name:'Параметры списка наблюдения'})).not.toBeVisible();
  await watch.getByRole('columnheader',{name:/Сделки/}).getByRole('button').click();
  await expect(rows.first()).toContainText('ETH');
  await expect(rows).toHaveCount(5);
  await page.reload();
  await page.getByRole('navigation',{name:'Разделы',exact:true}).getByRole('button',{name:'Список наблюдения',exact:true}).click();
  await watch.getByRole('button',{name:'Настройки списка наблюдения',exact:true}).click();
  await expect(toggle).not.toBeChecked();
  await expect(threshold).toHaveValue('0.5');
  await toggle.check();
  await expect(row('LINK').locator('td.attention-dim')).toHaveCount(1);
  await expect(rows).toHaveCount(5);
  await page.keyboard.press('Escape');
  await watch.getByRole('textbox',{name:'Поиск монеты'}).fill('LINK');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('LINK');
});

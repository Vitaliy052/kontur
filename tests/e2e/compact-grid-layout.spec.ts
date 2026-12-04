import {expect,test} from '@playwright/test';
import {writeFile} from 'node:fs/promises';
import type {Page} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {instrumentId} from '../../packages/contracts/src/market.ts';
import type {Exchange,WatchlistRow} from '../../packages/contracts/src/market.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../packages/contracts/src/time.ts';

const at=Date.UTC(2026,10,27,12);
const row=(exchange:Exchange,symbol:string,priceChange24h:number,volatility24h:number,natr5m:number|null,turnover24h:string|null=null):WatchlistRow=>({
  id:instrumentId(exchange,symbol),exchange,symbol,priceChange24h,volatility24h,natr5m,turnover24h,trades24h:null,
});
const markets={
  binance:[row('binance','FASTUSDT',14,25,null,'5320000.75'),row('binance','DROPUSDT',-11,30,1.5)],
  bybit:[row('bybit','FASTUSDT',12,10,null),row('bybit','WIDEUSDT',3,47,2.3),row('bybit','QUIETUSDT',-2,7,.5)],
};

async function mockMarket(page:Page,rows:Record<Exchange,WatchlistRow[]>,pins:string[]=[]) {
  const subscriptions:string[][]=[];
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='chart.subscribe') subscriptions.push(message.ids);
  }));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname) {
      case '/api/session': return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap': return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins,size:9,exchanges:['binance','bybit']}},sources:{},signals:[]}});
      case '/api/watchlist': return route.fulfill({json:rows[url.searchParams.get('exchange') as Exchange]});
      case '/api/chart': {
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        const bars=Array.from({length:80},(_,i)=>({openAt:frameBucket(at,frame)-(79-i)*frameMs(frame),
          open:'100',high:'103',low:'99',close:i%2?'101':'102',turnover:'2000',final:true,quality:'complete',revision:0}));
        return route.fulfill({json:{instrumentId:url.searchParams.get('instrumentId'),bars,signals:[],oi:[],liq:[],
          status:'Наблюдение',history:{nextBefore:null,asOf:at}}});
      }
      default: return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  return subscriptions;
}

for(const width of [1500,1280,380])test(`compact grid gives the chart space and keeps controls visible at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:1000});
  const rows=Array.from({length:9},(_,i)=>row('binance',i===0?'1000PEPEUSDT':`COIN${i}USDT`,12.34,45.67,1.23,'123400000'));
  await mockMarket(page,{binance:rows,bybit:[]});
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  const grid=page.getByRole('region',{name:'Сетка',exact:true});
  await expect(grid.getByRole('heading',{name:'Сетка',exact:true})).toHaveCount(0);
  await expect(grid.getByRole('group',{name:'Биржа сетки'})).toHaveCount(0);
  const cards=grid.getByTestId('market-grid-card');
  await expect(cards).toHaveCount(9);
  await expect(cards.first().locator('.chart canvas').first()).toBeVisible();
  let originalChartHeight:number|undefined;
  if(width>=1280){
    const previousSizing=await page.addStyleTag({content:'.market-grid-card .chart{height:clamp(180px,calc((100dvh - 440px)/3),276px)}'});
    originalChartHeight=(await cards.first().locator('.chart').boundingBox())!.height;
    await previousSizing.evaluate(element=>element.parentNode?.removeChild(element));
  }
  const bounds=await cards.evaluateAll(cards=>cards.map(card=>{
    const box=(selector:string)=>{const r=(selector===':scope'?card:card.querySelector(selector)!).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
    return {card:box(':scope'),header:box('header'),identity:box('.market-grid-symbol'),metrics:box('.market-grid-metrics'),actions:box('.chart-open-actions'),chart:box('.chart')};
  }));
  for(const b of bounds){
    expect(b.actions.right).toBeLessThanOrEqual(b.card.right);
    expect(b.metrics.right).toBeLessThanOrEqual(b.card.right);
    if(width>=1280){
      expect(b.metrics.y).toBeLessThan(b.identity.bottom);
      expect(b.actions.y).toBeLessThan(b.identity.bottom);
      expect(b.header.height).toBeLessThanOrEqual(38);
      expect(b.chart.height).toBeGreaterThan(205);
      expect(b.chart.height-originalChartHeight!).toBeGreaterThan(40);
    }
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:`output/chart-grid-refinement/grid-${width}.png`,fullPage:true});
  await writeFile(`output/chart-grid-refinement/grid-${width}-bounds.json`,JSON.stringify({width,originalChartHeight,bounds},null,2));
  console.log(JSON.stringify({width,originalChartHeight,bounds:bounds[0]}));
});
for(const width of [1280,380])test(`watchlist exchange selector and bright values at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:1000});
  await mockMarket(page,markets);
  await page.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const list=page.getByRole('region',{name:'Список наблюдения',exact:true});
  const venues=list.getByRole('group',{name:'Биржа списка наблюдения'});
  await expect(venues.getByRole('button',{name:'Binance',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(list.locator('tbody')).toContainText('DROP');
  const cell=list.locator('tbody tr').first().locator('td').nth(2);
  await expect(cell).toHaveCSS('color','rgb(243, 246, 250)');
  await expect(cell).toHaveCSS('font-weight','650');
  await page.evaluate(()=>document.documentElement.dataset.theme='light');
  await expect(cell).toHaveCSS('color','rgb(23, 40, 61)');
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await venues.getByRole('button',{name:'Bybit',exact:true}).click();
  await expect(venues.getByRole('button',{name:'Bybit',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(list.locator('tbody')).toContainText('WIDE');
  await expect(list.locator('tbody')).not.toContainText('DROP');
  await list.getByRole('button',{name:'Отметить флажком WIDEUSDT'}).click();
  await expect(list.getByRole('button',{name:'Снять флажок WIDEUSDT'})).toHaveAttribute('aria-pressed','true');
  await page.screenshot({path:`output/chart-grid-refinement/watchlist-${width}.png`,fullPage:true});
});

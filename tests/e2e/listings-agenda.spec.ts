import {expect,test,type Page} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Listing,ListingCalendar} from '../../packages/contracts/src/listings.ts';

const now=Date.UTC(2026,11,5,14);
const source={state:'available' as const,lastSuccessAt:now,lastAttemptAt:now};
const base:Listing={id:'today',exchange:'bybit',market:'perpetual',symbol:'VELAUSDT',status:'announced',source:'official',
  title:'Официальный анонс VELA',url:'https://announcements.bybit.com/en-US/article/vela--blt123/',announcementId:'blt123',
  startsAt:Date.UTC(2026,11,5,16),depositsAt:null,publishTime:now-86400000,updatedAt:now,version:1};

async function fixture(page:Page,crowded=false){
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async(value:string)=>{Reflect.set(window,'copiedTicker',value);}}}));
  let upcoming:Listing[]=[{...base,id:'later',exchange:'binance',market:'spot',symbol:'NOVAUSDT',startsAt:Date.UTC(2026,11,8,12)},
    {...base,id:'undated',symbol:'VECTORUSDT',startsAt:null,status:'postponed'},base,
    {...base,id:'midnight',symbol:'LATEUSDT',startsAt:Date.UTC(2026,11,8,22,30)}];
  if(crowded)upcoming.push(...['ORBIT','LUMA','THIRD'].map((symbol,i)=>({...base,id:'extra-'+i,symbol:symbol+'USDT',startsAt:Date.UTC(2026,11,8,14+i)})));
  let failed=false;
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url()),req=route.request();
    if(url.pathname==='/api/session')return route.fulfill({json:{csrf:'agenda-test'}});
    if(url.pathname==='/api/bootstrap')return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:now,value:profile},workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},sources:{},signals:[],signalAlternatives:[]}});
    if(url.pathname==='/api/watchlist/instrument'){
      const id=url.searchParams.get('instrumentId');
      return route.fulfill({json:id==='bybit:usdt-perp:VELAUSDT'?{id,status:'trading',priceChange24h:7.5,turnover24h:'12000000'}:{id,status:'unknown'}});
    }
    if(url.pathname==='/api/chart')return route.fulfill({json:{instrumentId:'bybit:usdt-perp:VELAUSDT',bars:[],oi:[],liq:[],signals:[],status:'Наблюдение'}});
    if(url.pathname.endsWith('/history'))return route.fulfill({json:{previous:[{...base,version:0,status:'postponed',startsAt:null}]}});
    if(req.method()==='PATCH'||req.method()==='POST'){
      const body=req.postDataJSON();const saved={...base,...body,id:body.symbol==='EDITUSDT'?'today':'new',source:'manual',version:2};
      upcoming=[saved,...upcoming.filter(x=>x.id!==saved.id)];return route.fulfill({json:saved});
    }
    if(url.pathname!=='/api/listings')return route.fulfill({json:[]});
    if(failed)return route.fulfill({status:503,json:{error:'Временная ошибка источника'}});
    const exchange=url.searchParams.get('exchange'),market=url.searchParams.get('market');
    const filter=(items:Listing[])=>items.filter(x=>(!exchange||x.exchange===exchange)&&(!market||x.market===market));
    const offset=Number(url.searchParams.get('archiveOffset')??0);
    const data:ListingCalendar={upcoming:filter(upcoming),archive:filter(offset===0?[{...base,id:'cancelled',symbol:'CANCELUSDT',status:'cancelled',startsAt:Date.UTC(2026,11,4,12)}]:[{...base,id:'old',symbol:'OLDUSDT',status:'launched',startsAt:Date.UTC(2026,10,30,22,30)}]),hasMoreArchive:offset===0,
      reviews:[],binance:source,bybit:source};
    return route.fulfill({json:data});
  });
  await page.goto('/');await page.getByRole('button',{name:'Листинги',exact:true}).click();
  await expect(page.getByRole('button',{name:'Открыть листинг VELAUSDT',exact:true})).toBeVisible();
  return {remove:()=>{upcoming=upcoming.filter(item=>item.id!=='today');upcoming.push({...base,id:'replacement',symbol:'REPLACEMENTUSDT'});},fail:()=>{failed=true;},move:()=>{upcoming=upcoming.map(item=>item.id==='today'?{...item,startsAt:Date.UTC(2026,11,9,13),status:'postponed',version:2}:item);}};
}



test('opens all events on today and requests a complete month without pagination or technical panels',async({page})=>{
 await fixture(page);
 await expect(page.getByRole('button',{name:'Все события',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(page.getByRole('button',{name:/^5 декабря 2026/})).toHaveAttribute('aria-pressed','true');
 await expect(page.getByText('Декабрь 2026',{exact:true})).toBeVisible();
 await expect(page.locator('.listing-pages,.listing-sources,.listing-reviews')).toHaveCount(0);
 const panel=page.getByRole('region',{name:'Подробности листинга'});
 await expect(panel.getByText('Источник записи')).toHaveCount(0);
 await expect(panel.getByRole('button',{name:'Уточнить',exact:true})).toHaveCount(0);
 const next=page.waitForRequest(request=>request.url().includes('/api/listings?')&&new URL(request.url()).searchParams.get('month')==='2027-01');
 await page.getByRole('button',{name:'Следующий месяц'}).click();await next;
});
test('three equal cards and overflow open a full day list explicitly',async({page})=>{
 await fixture(page,true);
 const cell=page.locator('.listing-day-cell').filter({has:page.getByRole('button',{name:/^8 декабря 2026/})});
 await expect(cell.locator('.listing-month-event')).toHaveCount(3);
 const boxes=await cell.locator('.listing-month-event').evaluateAll(nodes=>nodes.map(x=>x.getBoundingClientRect().height));expect(Math.max(...boxes)-Math.min(...boxes)).toBeLessThan(1);
 await cell.getByRole('button',{name:/Ещё 1 событий/}).click();
 const dialog=page.getByRole('dialog',{name:/Листинги за/});await expect(dialog.getByRole('button',{name:/Выбрать листинг/})).toHaveCount(4);
 await dialog.getByRole('button',{name:'Выбрать листинг THIRDUSDT',exact:true}).click();
 await expect(dialog).toHaveCount(0);await expect(page.getByRole('region',{name:'Подробности листинга'}).getByRole('heading',{name:'THIRDUSDT'})).toBeVisible();
});

test('Binance and Bybit lead each day and neutral overflow still exposes all venues',async({page})=>{
 await fixture(page);
 const events=(['gate','binance','bybit','okx','mexc'] as const).map((exchange,i)=>({...base,id:'priority-'+i,exchange,
   symbol:exchange.toUpperCase()+'USDT',startsAt:now+[60,180,120,30,15][i]*60000}));
 await page.route('**/api/listings?*',route=>route.fulfill({json:{upcoming:events,archive:[],hasMoreArchive:false,reviews:[],binance:source,bybit:source}}));
 await page.getByRole('button',{name:'Обновить',exact:true}).click();
 const cell=page.locator('.listing-day-cell').filter({has:page.getByRole('button',{name:/^5 декабря 2026/})});
 await expect(cell.locator('.listing-month-event-open strong')).toHaveText(['BINANCEUSDT','BYBITUSDT','MEXCUSDT']);
 await cell.getByRole('button',{name:/Ещё 2 событий/}).click();
 await expect(page.getByRole('dialog',{name:/Листинги за/}).locator('.listing-day-events strong')).toHaveText(['BINANCEUSDT','BYBITUSDT','MEXCUSDT','OKXUSDT','GATEUSDT']);
});

test('listing filters support keyboard selection and close with Escape',async({page})=>{
 await fixture(page);const market=page.getByRole('combobox',{name:'Рынок',exact:true});
 await market.focus();await page.keyboard.press('ArrowDown');await expect(page.getByRole('listbox',{name:'Рынок'})).toBeVisible();
 await expect(page.getByRole('option',{name:'Все рынки',exact:true})).toBeFocused();
 await page.keyboard.press('End');
 await expect(page.getByRole('option',{name:'Фьючерсы',exact:true})).toBeFocused();
 await page.keyboard.press('Enter');await expect(market).toContainText('Фьючерсы');
 await page.getByRole('combobox',{name:'Биржа',exact:true}).click();
 await expect(page.getByRole('listbox',{name:'Биржа'}).getByRole('option')).toHaveText([
   'Все биржи✓','Binance','Bybit','Gate','BingX','OKX','Bitget','MEXC',
 ]);
 await page.keyboard.press('Escape');
 await expect(page.getByRole('listbox',{name:'Биржа'})).not.toBeVisible();
});
test('listing details retain market metrics without chart actions or unsupported-chart explanations',async({page})=>{
 const marketRequests:string[]=[];
 page.on('request',request=>{
   const url=new URL(request.url());
   if(url.pathname.startsWith('/api/watchlist'))marketRequests.push(url.pathname+' '+url.searchParams.get('instrumentId'));
 });
 await page.addInitScript(()=>{Reflect.deleteProperty(Array.prototype,'toSorted');});
 await fixture(page);const panel=page.getByRole('region',{name:'Подробности листинга'});
 await expect(panel).toContainText('7,5');await expect(panel.getByRole('button',{name:/график/})).toHaveCount(0);
 await page.getByRole('button',{name:'Открыть листинг NOVAUSDT',exact:true}).locator('time').click();
 await expect(panel.getByRole('button',{name:/график/})).toHaveCount(0);await expect(panel).not.toContainText('графики пока не подключены');
 await expect(panel.locator('.listing-market-info')).toHaveCount(0);
 expect(marketRequests).toEqual(['/api/watchlist/instrument bybit:usdt-perp:VELAUSDT']);
});

test('search and venue still compose and selecting an empty day shows no unrelated event',async({page})=>{
 await fixture(page);await page.getByRole('searchbox',{name:'Поиск монеты'}).fill('late');
 await expect(page.locator('.listing-month-event')).toHaveCount(1);
 await page.getByRole('combobox',{name:'Биржа',exact:true}).click();await page.getByRole('option',{name:'Binance',exact:true}).click();await expect(page.locator('.listing-month-event')).toHaveCount(0);
 await page.getByRole('button',{name:'Сбросить фильтры',exact:true}).click();await page.getByRole('button',{name:/^6 декабря 2026/}).click();
 await expect(page.getByRole('region',{name:'Подробности листинга'}).getByRole('heading')).toHaveCount(0);
});
for(const theme of ['dark','light'])test(`phone month and bottom card remain usable (${theme})`,async({page})=>{
 await page.setViewportSize({width:360,height:800});await page.addInitScript(theme=>localStorage.setItem('kontur.theme',theme),theme);await fixture(page);
 await page.locator('.listing-mobile-events .listing-row-time').first().click();const modal=page.getByRole('dialog',{name:'Выбранный листинг'});
 await expect(modal).toBeVisible();await page.keyboard.press('Escape');expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(360);
 await page.screenshot({path:`output/listings-polish/mobile-${theme}.png`});
});
test('a selected event follows a corrected date and survives refresh failure',async({page})=>{
 const state=await fixture(page);await page.getByRole('button',{name:'Открыть листинг VELAUSDT',exact:true}).locator('time').click();
 state.move();await page.getByRole('button',{name:'Обновить',exact:true}).click();const panel=page.getByRole('region',{name:'Подробности листинга'});await expect(panel).toContainText('9 декабря');
 state.fail();await page.getByRole('button',{name:'Обновить',exact:true}).click();await expect(panel).toContainText('9 декабря');
});

test('filtering preserves the browsed calendar month',async({page})=>{
 await fixture(page);await page.getByRole('button',{name:'Следующий месяц'}).click();await page.getByRole('searchbox',{name:'Поиск монеты'}).fill('NOVA');await expect(page.getByText('Январь 2027',{exact:true})).toBeVisible();
});
test('removed selected event is not replaced by another instrument after refresh',async({page})=>{
 const state=await fixture(page);await page.getByRole('button',{name:'Открыть листинг VELAUSDT',exact:true}).locator('time').click();state.remove();await page.getByRole('button',{name:'Обновить',exact:true}).click();await expect(page.getByRole('region',{name:'Подробности листинга'}).getByRole('heading')).toHaveCount(0);
});

test('rounded day rows keep text inset in the sidebar and full-day modal',async({page})=>{
 await fixture(page,true);const rows=page.locator('.listing-day-events').first();const row=rows.getByRole('button').first();
 expect(await row.evaluate(node=>parseFloat(getComputedStyle(node).borderRadius))).toBeGreaterThanOrEqual(8);
 expect(await row.evaluate(node=>parseFloat(getComputedStyle(node).paddingLeft))).toBeGreaterThanOrEqual(10);
 await page.getByRole('button',{name:/Ещё 1 событий/}).click();const modal=page.getByRole('dialog',{name:/Листинги за/});expect(await modal.locator('.listing-day-events>button').first().evaluate(node=>parseFloat(getComputedStyle(node).borderRadius))).toBeGreaterThanOrEqual(8);
});
test('listing details have no chart formats, source link, manual add or static legend',async({page})=>{
 await fixture(page);const panel=page.getByRole('region',{name:'Подробности листинга'});
 await expect(panel.getByRole('link')).toHaveCount(0);await expect(page.locator('.listing-calendar-legend')).toHaveCount(0);
 await expect(panel.getByRole('button',{name:/график/})).toHaveCount(0);await expect(page.getByRole('button',{name:'Добавить листинг',exact:true})).toHaveCount(0);
});
test('an elapsed announced listing consistently displays started trading',async({page})=>{
 await fixture(page);await page.clock.setFixedTime(new Date(now+3*3600000));await page.getByRole('button',{name:'Обновить',exact:true}).click();
 await page.getByRole('button',{name:'Открыть листинг VELAUSDT',exact:true}).locator('time').click();const panel=page.getByRole('region',{name:'Подробности листинга'});
 await expect(panel.locator('header')).toContainText('Торги открыты');await expect(panel.locator('header')).not.toContainText('Запланирован');
});

test('new listing venue labels are correct and cannot open a substituted native chart',async({page})=>{
 await fixture(page);
 await page.route('**/api/listings?*',route=>route.fulfill({json:{upcoming:[{...base,id:'gate-test',exchange:'gate',symbol:'GATECOINUSDT'}],archive:[],hasMoreArchive:false,reviews:[],binance:source,bybit:source}}));
 await page.getByRole('combobox',{name:'Биржа',exact:true}).click();await page.getByRole('option',{name:'Gate',exact:true}).click();
 const cell=page.locator('.listing-month-event');await expect(cell).toContainText('Gate');await expect(cell).not.toContainText('Bybit');
 await cell.locator('time').click();const panel=page.getByRole('region',{name:'Подробности листинга'});await expect(panel.getByRole('heading',{name:'GATECOINUSDT',exact:true})).toBeVisible();await expect(panel.getByRole('button',{name:/график/})).toHaveCount(0);
});

import {expect,test} from '@playwright/test';
import type {Page} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {instrumentId} from '../../packages/contracts/src/market.ts';
import type {Exchange,WatchlistRow} from '../../packages/contracts/src/market.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../packages/contracts/src/time.ts';

const at=Date.now();
const row=(exchange:Exchange,symbol:string,priceChange24h:number,volatility24h:number,natr5m:number|null,turnover24h:string|null=null):WatchlistRow=>({
  id:instrumentId(exchange,symbol),exchange,symbol,priceChange24h,volatility24h,natr5m,turnover24h,trades24h:null,
});
const markets={
  binance:[row('binance','FASTUSDT',14,25,null,'5320000.75'),row('binance','DROPUSDT',-11,30,1.5)],
  bybit:[row('bybit','FASTUSDT',12,10,null),row('bybit','WIDEUSDT',3,47,2.3),row('bybit','QUIETUSDT',-2,7,.5)],
};

async function mockMarket(page:Page,rows:Record<Exchange,WatchlistRow[]>,pins:string[]=[]) {
  const subscriptions:string[][]=[];
  let workspace={version:1,value:{pins,size:9,exchanges:['binance','bybit']}};
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='chart.subscribe') subscriptions.push(message.ids);
  }));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname) {
      case '/api/session': return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap': return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},
        workspace,sources:{},signals:[]}});
      case '/api/workspace': {
        if(route.request().method()==='PUT')workspace={version:workspace.version+1,value:route.request().postDataJSON().value};
        return route.fulfill({json:workspace});
      }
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

test('updates the healthy venue on schedule while the other request is stuck',async({page})=>{
  await page.clock.install();
  await mockMarket(page,markets);
  let healthy=0,blocked=0;
  const gate=Promise.withResolvers<void>();
  await page.route('**/api/watchlist?*',async route=>{
    const exchange=new URL(route.request().url()).searchParams.get('exchange') as Exchange;
    if(exchange==='bybit'){blocked++;await gate.promise;}
    else healthy++;
    await route.fulfill({json:markets[exchange]});
  });
  try{
    await page.getByRole('button',{name:'Сетка',exact:true}).click();
    await expect.poll(()=>blocked).toBe(1);
    await expect(page.getByTestId('market-grid-card').first()).toContainText('FASTUSDT');
    await page.clock.fastForward(16000);
    await expect.poll(()=>healthy).toBe(2);
    expect(blocked).toBe(1);
  }finally{gate.resolve();}
});

test('flag grid keeps both venues, supports unmarking and does not change pins',async({page})=>{
  const [fast,drop]=markets.binance;
  const subscriptions=await mockMarket(page,markets,[fast.id]);
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  const grid=()=>nav.getByRole('button',{name:'Сетка',exact:true}).click();
  const cards=page.getByTestId('market-grid-card');
  await grid();
  await page.getByRole('button',{name:'Флажки',exact:true}).click();
  await expect(cards).toHaveCount(0);
  await expect(page.getByText(/Пока нет отмеченных/)).toBeVisible();
  await nav.getByRole('button',{name:'Скринер',exact:true}).click();
  const pinned=page.getByTestId('signal-card');
  await pinned.getByRole('button',{name:'Отметить флажком FASTUSDT'}).click();
  await nav.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const watch=page.locator('.watchlist');
  await watch.getByLabel('Поиск монеты').fill('DROP');
  await watch.getByLabel('Поиск монеты').press('Enter');
  await watch.locator('.watch-heading').getByRole('button',{name:/флажком.*DROPUSDT/}).click();
  await watch.getByRole('button',{name:'Bybit',exact:true}).click();
  await watch.getByLabel('Поиск монеты').fill('FAST');
  await watch.locator('tbody').getByRole('button',{name:'Отметить флажком FASTUSDT'}).click();
  await grid();
  await expect(cards.getByRole('heading')).toHaveText(['FASTUSDT','DROPUSDT','FASTUSDT']);
  await expect(cards.locator('.exchange')).toHaveText(['Binance','Binance','Bybit']);
  await cards.first().getByRole('button',{name:'Снять флажок FASTUSDT'}).click();
  await expect.poll(()=>subscriptions.at(-1)).toEqual([drop.id,markets.bybit[0].id]);
  await nav.getByRole('button',{name:'Скринер',exact:true}).click();
  await expect(pinned.getByRole('button',{name:'Открепить FASTUSDT'})).toBeVisible();
});

test('flag grid pages past 27 and subscribes only to visible flags',async({page})=>{
  await page.setViewportSize({width:1500,height:1000});
  const rows=Array.from({length:28},(_,index)=>row('binance','COIN'+index+'USDT',0,0,null));
  await page.addInitScript(ids=>localStorage.setItem('kontur.watch.favorites',JSON.stringify(ids)),rows.map(r=>r.id));
  const subscriptions=await mockMarket(page,{binance:rows,bybit:[]});
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  await page.getByRole('button',{name:'Флажки',exact:true}).click();
  const cards=page.getByTestId('market-grid-card');
  await expect(cards).toHaveCount(9);
  const next=page.getByRole('button',{name:'Следующая страница'});
  for(let i=0;i<3;i++)await next.click();
  await expect(cards.getByRole('heading')).toHaveText(['COIN27USDT']);
  await expect.poll(()=>subscriptions.at(-1)).toEqual([rows[27].id]);
  await cards.getByRole('button',{name:'Снять флажок COIN27USDT'}).click();
  await expect(cards.getByRole('heading')).toHaveText(rows.slice(18,27).map(r=>r.symbol));
  expect(subscriptions.every(ids=>ids.length<=9)).toBe(true);
});

test('flagging a pin in settings only polls the venue with flags and stops on empty',async({page})=>{
  const reads:string[]=[];
  await page.clock.install();
  page.on('request',req=>{
    const url=new URL(req.url());
    if(url.pathname==='/api/watchlist')reads.push(url.searchParams.get('exchange')!);
  });
  await mockMarket(page,markets,[markets.bybit[0].id]);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Настройки'});
  await dialog.getByRole('button',{name:'Графики',exact:true}).click();
  await dialog.getByRole('button',{name:'Закрепления',exact:true}).click();
  await dialog.getByRole('button',{name:'Отметить флажком FASTUSDT'}).click();
  await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  const cards=page.getByTestId('market-grid-card');
  await expect(cards).toHaveCount(2);
  await page.getByRole('button',{name:'Флажки',exact:true}).click();
  await expect(cards.locator('.exchange')).toHaveText(['Bybit']);
  reads.length=0;
  await page.clock.fastForward(16_000);
  await expect.poll(()=>reads).toEqual(['bybit']);
  await cards.getByRole('button',{name:'Снять флажок FASTUSDT'}).click();
  await expect(cards).toHaveCount(0);
  reads.length=0;
  await page.clock.fastForward(16_000);
  expect(reads).toEqual([]);
});

test('flag controls work in single and multi-frame charts',async({page})=>{
  await mockMarket(page,markets);
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  const card=page.getByTestId('market-grid-card').first();
  await card.getByRole('button',{name:/Развернуть график/}).click();
  const panel=page.getByRole('complementary',{name:'График инструмента'});
  await panel.getByRole('button',{name:'Отметить флажком FASTUSDT'}).click({timeout:3500});
  await panel.getByRole('button',{name:'Мульти-ТФ'}).click();
  const dialog=page.getByRole('dialog',{name:'Расширенный график инструмента'});
  await dialog.getByRole('button',{name:'Снять флажок FASTUSDT'}).click();
  await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();
  await expect(card.getByRole('button',{name:'Отметить флажком FASTUSDT'})).toBeVisible();
});

test('ranks charts without signals and opens a market at the selected timeframe',async({page})=>{
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async(value:string)=>{
      sessionStorage.setItem('test.copiedTicker',value);
    }}});
  });
  const subscriptions=await mockMarket(page,markets);
  await expect(page.getByText('Сигналов пока нет')).toBeVisible();
  await page.getByRole('button',{name:'Сетка',exact:true}).click({timeout:4000});
  const cards=page.getByTestId('market-grid-card');
  const tickers=cards.getByRole('heading');
  await expect(tickers).toHaveText(['FASTUSDT','WIDEUSDT']);
  await expect(cards.first().locator('.exchange')).toHaveText('Binance');
  await cards.first().getByRole('button',{name:'Копировать FASTUSDT'}).click();
  await expect(page.getByRole('status').filter({hasText:'Скопирован FASTUSDT'})).toBeVisible();
  expect(await page.evaluate(()=>sessionStorage.getItem('test.copiedTicker'))).toBe('FASTUSDT');
  await expect(page.getByRole('complementary',{name:'График инструмента'})).toHaveCount(0);
  const volume=cards.first().locator('.market-grid-metrics').getByText('5.32M',{exact:true});
  await expect(volume).toBeVisible();
  await volume.hover();
  await expect(page.getByRole('tooltip')).toContainText('Оборот за 24 ч');
  await expect(cards.last().locator('.market-grid-metrics > span').last()).toHaveText('—');
  await expect(cards.first().locator('.market-grid-metrics')).toHaveCSS('display','flex');
  await expect(cards.first().locator('.chart canvas').first()).toBeVisible();
  await page.getByRole('button',{name:'Падение цены'}).click();
  await expect(tickers).toHaveText(['DROPUSDT','QUIETUSDT']);
  await page.getByRole('button',{name:'Волатильность',exact:true}).click();
  await expect(tickers).toHaveText(['WIDEUSDT','DROPUSDT','FASTUSDT','QUIETUSDT']);
  await page.getByRole('button',{name:'NATR',exact:true}).click();
  await expect(tickers).toHaveText(['WIDEUSDT','DROPUSDT','QUIETUSDT']);
  await expect(page.getByText('NATR рассчитан для 3 из 5 инструментов')).toHaveCount(0);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('navigation',{name:'Разделы настроек'}).getByRole('button',{name:'Биржи',exact:true}).click();
  await page.getByRole('group',{name:'Биржи сетки'}).getByRole('button',{name:'Bybit',exact:true}).click();
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  await expect(tickers).toHaveText(['WIDEUSDT','QUIETUSDT']);
  await expect.poll(()=>subscriptions.at(-1)).toEqual(['bybit:usdt-perp:QUIETUSDT','bybit:usdt-perp:WIDEUSDT']);
  await page.getByRole('group',{name:'Таймфрейм сетки'}).getByRole('button',{name:'15м'}).click();
  await page.getByRole('button',{name:'Развернуть график WIDEUSDT · Bybit'}).click();
  const expanded=page.getByRole('complementary',{name:'График инструмента'});
  await expect(expanded.getByRole('button',{name:'15м'})).toHaveAttribute('aria-pressed','true');
  await expect(expanded.locator('.chart canvas').first()).toBeVisible();
  await expanded.getByRole('button',{name:'Закрыть'}).click();
  await page.getByRole('button',{name:'Скринер',exact:true}).click();
  await expect(cards).toHaveCount(0);
  await expect.poll(()=>subscriptions.at(-1)).toEqual([]);
});

test('pages through up to 27 ranked charts in a 3 by 3 grid and subscribes to the visible instruments',async({page})=>{
  await page.setViewportSize({width:1500,height:1000});
  const symbol=(rank:number)=>`COIN${String(rank).padStart(2,'0')}USDT`;
  const rows=Array.from({length:29},(_,index)=>row('binance',symbol(index+1),29-index,index+1,null));
  const subscriptions=await mockMarket(page,{binance:rows.slice().reverse(),bybit:[]});
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  const pager=page.getByRole('navigation',{name:'Страницы сетки'});
  const next=pager.getByRole('button',{name:'Следующая страница'});
  const previous=pager.getByRole('button',{name:'Предыдущая страница'});
  const tickers=page.getByTestId('market-grid-card').getByRole('heading');
  await expect(pager.getByText('Страница 1 из 3')).toBeVisible();
  await expect(previous).toBeDisabled();
  await expect(tickers).toHaveText(rows.slice(0,9).map(row=>row.symbol));
  const boxes=await page.getByTestId('market-grid-card').evaluateAll(cards=>cards.map(card=>{
    const r=card.getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y)};
  }));
  expect(new Set(boxes.map(box=>box.x)).size).toBe(3);
  expect(new Set(boxes.map(box=>box.y)).size).toBe(3);
  await page.getByTestId('market-grid-card').first().getByRole('button',{name:/^Развернуть график/}).click();
  // The side panel overlaps the pager, which remains reachable by keyboard.
  await next.press('Enter');
  await expect(tickers).toHaveText(rows.slice(9,18).map(row=>row.symbol));
  await expect.poll(()=>subscriptions.at(-1)).toEqual([rows[0].id,...rows.slice(9,17).map(row=>row.id)]);
  await page.getByRole('complementary',{name:'График инструмента'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  await expect.poll(()=>subscriptions.at(-1)).toEqual(rows.slice(9,18).map(row=>row.id));
  await pager.getByRole('button',{name:'3',exact:true}).click();
  await expect(pager.getByText('Страница 3 из 3')).toBeVisible();
  await expect(tickers).toHaveText(rows.slice(18,27).map(row=>row.symbol));
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(tickers).toHaveText(rows.slice(9,18).map(row=>row.symbol));
  await page.getByRole('button',{name:'Волатильность',exact:true}).click();
  await expect(pager.getByText('Страница 1 из 3')).toBeVisible();
  await expect(tickers).toHaveText(rows.slice(-9).reverse().map(row=>row.symbol));
  await pager.getByRole('button',{name:'3',exact:true}).click();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('navigation',{name:'Разделы настроек'}).getByRole('button',{name:'Биржи',exact:true}).click();
  await page.getByRole('group',{name:'Биржи сетки'}).getByRole('button',{name:'Binance',exact:true}).click();
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  await expect(pager.getByText('Страница 1 из 3')).toBeVisible();
});

test('synchronizes zoom only when enabled and uses the shortcut set in settings',async({page})=>{
  await mockMarket(page,markets);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const categories=page.getByRole('navigation',{name:'Разделы настроек'});
  await categories.getByRole('button',{name:'Биржи',exact:true}).click();
  const turnover='Минимум оборота 24 ч, USDT';
  const binance=page.getByRole('group',{name:'Binance',exact:true});
  const bybit=page.getByRole('group',{name:'Bybit',exact:true});
  await expect(binance.getByLabel(turnover)).toHaveValue('3000000');
  await binance.getByLabel(turnover).fill('5000000');
  await expect(bybit.getByLabel(turnover)).toHaveValue('3000000');
  await expect(page.getByLabel('Глубина графика, свечи')).toHaveCount(0);
  await categories.getByRole('button',{name:'Горячие клавиши',exact:true}).click();
  const shortcut=page.getByRole('textbox',{name:'Общий масштаб графиков'});
  await expect(shortcut).toHaveValue('Z');
  await shortcut.press('V');
  await expect(shortcut).toHaveValue('V');
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  const mode=page.getByRole('button',{name:/Масштаб графиков/});
  const cards=page.getByTestId('market-grid-card');
  const plot='.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child';
  const first=cards.nth(0).locator(plot),second=cards.nth(1).locator(plot);
  const pixels=(canvas:ReturnType<Page['locator']>)=>canvas.evaluate(element=>(element as HTMLCanvasElement).toDataURL());
  await expect(second).toBeVisible();
  await expect(mode).toHaveAttribute('aria-pressed','false');
  await page.keyboard.press('v');
  await expect(mode).toHaveAttribute('aria-pressed','true');
  const hoverPlot=async()=>{
    const box=(await first.boundingBox())!;
    await page.mouse.move(box.x+box.width*.6,box.y+box.height*.5);
  };
  await hoverPlot();
  const before=await pixels(second);
  await page.mouse.wheel(0,-420);
  await expect.poll(()=>pixels(second)).not.toEqual(before);
  await mode.click();
  await expect(mode).toHaveAttribute('aria-pressed','false');
  await hoverPlot();
  const after=await pixels(second),beforeLocal=await pixels(first);
  await page.mouse.wheel(0,240);
  await expect.poll(()=>pixels(first)).not.toEqual(beforeLocal);
  expect(await pixels(second)).toEqual(after);
  await page.getByRole('button',{name:'Скринер',exact:true}).click();
  await expect(mode).toHaveAttribute('aria-pressed','false');
  await page.keyboard.press('v');
  await expect(mode).toHaveAttribute('aria-pressed','true');
});

test('the screener button synchronizes zoom between visible chart cards',async({page})=>{
  await mockMarket(page,markets,[markets.binance[0].id,markets.bybit[1].id]);
  const timeframe=page.getByRole('group',{name:'Таймфрейм скринера'});
  await timeframe.getByRole('button',{name:'5м',exact:true}).click();
  const mode=page.getByRole('button',{name:/Масштаб графиков/});
  await expect(mode).toHaveAttribute('aria-pressed','false');
  await mode.click();
  await expect(mode).toHaveAttribute('aria-pressed','true');
  const plot='.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child';
  const cards=page.getByTestId('signal-card');
  const first=cards.nth(0).locator(plot),second=cards.nth(1).locator(plot);
  await expect(second).toBeVisible();
  const box=(await first.boundingBox())!;
  const image=()=>second.evaluate(el=>(el as HTMLCanvasElement).toDataURL());
  const before=await image();
  await page.mouse.move(box.x+box.width*.6,box.y+box.height*.5);
  await page.mouse.wheel(0,-420);
  await expect.poll(image).not.toEqual(before);
});

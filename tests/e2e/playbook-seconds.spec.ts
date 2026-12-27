import {test,expect} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {playbookStep,secondFrames,type PlaybookFrame} from '../../packages/contracts/src/playbook.ts';

test('second frames stay inside playbook and keep Moscow time across calendar, step, ruler and frame switches',async({page})=>{
  const errors:string[]=[],seconds:string[]=[],normal:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const workspace={version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}};
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url()),q=url.searchParams;
    if(url.pathname==='/api/chart'||url.pathname==='/api/playbook/seconds'){
      const frame=q.get('frame') as PlaybookFrame,step=playbookStep(frame),end=Number(q.get('before'));
      (url.pathname==='/api/chart'?normal:seconds).push(frame);
      const bars=Array.from({length:480},(_,i)=>({openAt:end-(480-i)*step,
        open:'100',high:'105',low:'99',close:'102',turnover:'100',quality:'complete',final:true,revision:0}));
      return route.fulfill({json:{instrumentId:q.get('instrumentId'),bars,tickSize:'0.01',signals:[],oi:[],liq:[]}});
    }
    const data:Record<string,unknown>={session:{csrf:'test'},workspace,
      bootstrap:{cursor:0,settings:{version:1,effectiveAt:Date.now(),value:profile},workspace,sources:{},signals:[]}};
    return route.fulfill({json:data[url.pathname.slice(5)]??[]});
  });
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.goto('/');
  await expect(button('1с')).toHaveCount(0);
  await button('Плэйбук').click();
  const plot=page.getByRole('slider',{name:'Линия воспроизведения'});
  await expect(plot).toBeVisible();
  await button('Дата и время').click();
  await button('Предыдущий месяц').click();
  await page.locator('.pb-days button:not(.pb-other)').nth(12).click();
  await page.getByLabel('Время МСК').fill('11:06');
  await button('Перейти').click();
  for(const frame of secondFrames){
    const label=frame.replace('s','с');
    await button(label).click();
    await expect(button(label)).toHaveAttribute('aria-pressed','true');
    await expect(plot).toHaveAttribute('aria-valuetext','11:06:00');
    await button('Вперёд на свечу').click();
    await expect(plot).toHaveAttribute('aria-valuetext','11:06:'+frame.slice(0,-1).padStart(2,'0'));
    await plot.press('ArrowLeft');
    await expect(plot).toHaveAttribute('aria-valuetext','11:06:00');
    expect(seconds).toContain(frame);
  }
  await button('1с').click();
  await button('Дата и время').click();
  await page.getByLabel('Время МСК').fill('110637');
  await expect(page.getByLabel('Время МСК')).toHaveValue('11:06:37');
  await button('Перейти').click();
  await expect(plot).toHaveAttribute('aria-valuetext','11:06:37');
  const box=(await plot.boundingBox())!;
  const x=(i:number)=>box.x+17+i*(box.width-117)/120;
  await page.mouse.move(x(14.5),box.y+150);
  await expect(page.locator('.pb-cross-time')).toContainText(/11:05:34/);
  await page.mouse.down({button:'middle'});
  await page.mouse.move(x(26.5),box.y+110,{steps:4});
  await expect(page.getByTestId('price-ruler')).toContainText('12 с');
  await page.mouse.up({button:'middle'});
  await page.getByLabel('Скорость воспроизведения').selectOption('10');
  await button('Воспроизвести').click();
  await expect(plot).not.toHaveAttribute('aria-valuetext','11:06:37');
  await button('Пауза').click();
  await page.setViewportSize({width:390,height:850});
  await expect(button('30с')).toBeInViewport();
  expect(await page.locator('.pb-tools').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await button('10с').click();
  const week=page.getByRole('group',{name:'Последние семь завершённых суток'});
  const dates=week.getByRole('button');
  await expect(dates).toHaveCount(7);
  await expect(dates.last()).toBeInViewport();
  for(const date of [dates.first(),dates.last()]){
    const response=page.waitForResponse(r=>r.url().includes('playbook/seconds?')&&r.url().includes('limit=480'));
    await date.click();
    await response;
    await expect(date).toHaveAttribute('aria-pressed','true');
    await expect(plot).toHaveAttribute('aria-valuetext',/^11:06:[0-5]0$/);
  }
  await button('1м').click();
  await expect(week).toHaveCount(0);
  await expect(plot).toHaveAttribute('aria-valuetext',/^\d\d:\d\d$/);
  expect(normal.every(frame=>!frame.endsWith('s'))).toBe(true);
  expect(errors).toEqual([]);
});

test('avoids unavailable current day downloads and retries a failed historical day',async({page})=>{
  await page.clock.install({time:new Date('2026-03-12T12:00Z')});
  const workspace={version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}};
  let requests=0;
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url()),q=url.searchParams;
    if(url.pathname==='/api/playbook/seconds'){
      requests++;
      const step=playbookStep(q.get('frame') as PlaybookFrame);
      expect(Number(q.get('limit'))*step).toBe(240000);
      expect(Number(q.get('before'))).toBeLessThanOrEqual(Date.UTC(2026,2,12));
      if(requests===1)return route.fulfill({status:503,json:{error:'Архив не загрузился.'}});
      return route.fulfill({json:{instrumentId:q.get('instrumentId'),bars:[],tickSize:'0.01',aggregated:true}});
    }
    const data:Record<string,unknown>={session:{csrf:'test'},workspace,
      bootstrap:{cursor:0,settings:{version:1,effectiveAt:Date.now(),value:profile},workspace,sources:{},signals:[]},
      chart:{instrumentId:q.get('instrumentId'),bars:[],signals:[],oi:[],liq:[]}};
    return route.fulfill({json:data[url.pathname.slice(5)]??[]});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Плэйбук',exact:true}).click();
  await page.getByRole('button',{name:'1с',exact:true}).click();
  await expect(page.getByText(/после завершения суток/)).toBeVisible();
  expect(requests).toBe(0);
  await page.getByRole('button',{name:/Открыть 11/}).click();
  await expect(page.getByText(/Архив не загрузился/)).toBeVisible();
  await page.getByRole('button',{name:'Повторить',exact:true}).click();
  await expect(page.getByText('Нет сделок в интервале')).toBeVisible();
  await expect(page.getByText('Сгруппированные сделки Binance')).toBeVisible();
  for(const frame of secondFrames.slice(1)){
    await page.getByRole('button',{name:frame.replace('s','с'),exact:true}).click();
    await expect(page.getByRole('slider',{name:'Линия воспроизведения'})).toHaveAttribute('aria-valuetext','14:17:00');
  }
  expect(requests).toBeGreaterThanOrEqual(6);
});

test('switches to the daily archive and retries a failed next page at the exact replay boundary',async({page})=>{
  await page.clock.setFixedTime(new Date('2026-03-12T12:43Z'));
  const workspace={version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}};
  const cutoff=Date.UTC(2026,2,11,12);
  let attempts=0;
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url()),q=url.searchParams;
    if(url.pathname==='/api/playbook/seconds'){
      if(q.get('limit')==='240')return route.fulfill({status:503,json:{error:'Сделки недоступны.'}});
      if(Number(q.get('before'))>cutoff&&++attempts===1)
        return route.fulfill({status:503,json:{error:'Нет ответа.'}});
      return route.fulfill({json:{instrumentId:q.get('instrumentId'),bars:[],tickSize:'0.01'}});
    }
    const data:Record<string,unknown>={session:{csrf:'test'},workspace,
      bootstrap:{cursor:0,settings:{version:1,effectiveAt:Date.now(),value:profile},workspace,sources:{},signals:[]},
      chart:{instrumentId:q.get('instrumentId'),bars:[],signals:[],oi:[],liq:[]}};
    return route.fulfill({json:data[url.pathname.slice(5)]??[]});
  });
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.goto('/');
  await button('Плэйбук').click();
  await button('1с').click();
  await page.getByRole('button',{name:/Открыть 11/}).click();
  await button('Открыть архив за день').click();
  const plot=page.getByRole('slider',{name:'Линия воспроизведения'});
  await expect(plot).toHaveAttribute('aria-valuetext','15:00:00');
  expect(attempts).toBe(0);
  await button('Воспроизвести').click();
  await expect(button('Воспроизвести')).toBeVisible();
  await button('Повторить загрузку').click();
  await expect.poll(()=>attempts).toBe(2);
  await expect(button('Повторить загрузку')).toHaveCount(0);
  await expect(plot).toHaveAttribute('aria-valuetext','15:00:00');
  await button('Вперёд на свечу').click();
  await expect(plot).toHaveAttribute('aria-valuetext','15:00:01');
});

test('weekly selection follows all seconds and venues, reuses pages and leaves the next UTC day idle on pause',async({page})=>{
  await page.clock.setFixedTime(new Date('2026-03-12T12:00Z'));
  const workspace={version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}};
  const calls:URLSearchParams[]=[];
  const pair='bybit:usdt-perp:ZRXUSDT';
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url()),q=url.searchParams;
    if(url.pathname==='/api/playbook/seconds'){
      calls.push(q);
      const step=playbookStep(q.get('frame') as PlaybookFrame),before=Number(q.get('before'));
      const bars=[{openAt:before-step,open:'2',high:'2',low:'2',close:'2',turnover:'2',quality:'complete',final:true,revision:0}];
      return route.fulfill({json:{instrumentId:q.get('instrumentId'),bars,tickSize:'0.01'}});
    }
    const data:Record<string,unknown>={session:{csrf:'test'},workspace,
      bootstrap:{cursor:0,settings:{version:1,effectiveAt:Date.now(),value:profile},workspace,sources:{},signals:[]},
      instruments:[{status:'trading',value:{id:pair,symbol:'ZRXUSDT',exchange:'bybit'}}],
      chart:{instrumentId:q.get('instrumentId'),bars:[],signals:[],oi:[],liq:[]}};
    return route.fulfill({json:data[url.pathname.slice(5)]??[]});
  });
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const dates=page.getByRole('group',{name:'Последние семь завершённых суток'}).getByRole('button');
  const plot=page.getByRole('slider',{name:'Линия воспроизведения'});
  await page.goto('/');
  await button('Плэйбук').click();
  await button('1с').click();
  await dates.last().click();
  await expect(plot).toBeVisible();
  for(const frame of secondFrames){
    await button(frame.replace('s','с')).click();
    await expect(dates).toHaveCount(7);
    await expect(dates.last()).toHaveAttribute('aria-pressed','true');
    await expect(plot).toHaveAttribute('aria-valuetext','14:17:00');
  }
  expect(calls.every(q=>q.get('limit')==='480')).toBe(true);
  const loaded=calls.length;
  await button('1с').click();
  await expect(plot).toBeVisible();
  expect(calls.length).toBe(loaded);
  await page.getByLabel('Инструмент плэйбука').fill('ZRX');
  await page.locator('.pb-results button').first().click();
  await expect(plot).toBeVisible();
  expect(calls.at(-1)?.get('instrumentId')).toBe(pair);
  await button('Дата и время').click();
  await page.getByLabel('Время МСК').fill('025950');
  await button('Перейти').click();
  await expect(plot).toHaveAttribute('aria-valuetext','02:59:50');
  const end=Date.UTC(2026,2,11);
  await expect(page.getByText('Загружаю историю…')).toHaveCount(0);
  expect(Number(calls.at(-1)?.get('before'))).toBe(end);
  for(const frame of secondFrames){
    await button(frame.replace('s','с')).click();
    await expect(dates).toHaveCount(7);
    await expect(plot).toBeVisible();
    expect(calls.at(-1)?.get('instrumentId')).toBe(pair);
    expect(Number(calls.at(-1)?.get('before'))).toBe(end);
  }
  await button('Вперёд на свечу').click();
  await button('Вперёд на свечу').click();
  await expect.poll(()=>Number(calls.at(-1)?.get('before'))).toBeGreaterThan(end);
});

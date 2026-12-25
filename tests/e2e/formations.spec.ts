import {test,expect} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {FormationService} from '../../apps/server/src/market/formations/service.ts';
import {bar} from '../unit/formations/fixture.ts';

test('trends from closed candles open first, support stage and saved direction filters',async({page})=>{
  const minute=60000,now=Math.floor(Date.now()/(3*minute))*3*minute;
  const ids=['binance:usdt-perp:BTCUSDT','bybit:usdt-perp:ETHUSDT'];
  const service=new FormationService(async id=>Array.from({length:110},(_,i)=>{
    const price=(n:number)=>100+(id===ids[0]?Math.min(n,85)*.2-Math.max(0,n-85)*.2:-n*.1)+.09*Math.sin(n);
    const a=price(i-1),b=price(i);
    return bar(now/minute-110+i,Math.min(a,b)-.04,b,Math.max(a,b)+.04,a);
  }));
  for(const id of ids){
    service.catalogue([{id,turnover24h:'20000000'}],now);
    service.start(id,now);
    service.observe({instrumentId:id,kind:'trade',eventAt:now,receivedAt:now,tradeId:'1',source:'aggTrade',
      quality:'complete',qtyBase:'1',price:id===ids[0]?'112':'89',quoteTurnover:'100'});
    await service.tick(now+4000);
  }
  const list=service.list(now+5000);
  expect(list.trends.map(t=>t.stage)).toEqual(['pullback','active']);
  const workspace={version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}};
  const bars=Object.fromEntries(ids.map(id=>[id,service.bars(id)]));
  const requests:number[]=[];
  const surgeQueries:string[]=[];
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(()=>{}));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url()),before=Number(url.searchParams.get('before'));
    if(url.pathname==='/api/formations')surgeQueries.push(url.searchParams.get('surge')!);
    if(url.pathname==='/api/chart'&&before&&url.searchParams.get('panels')==='0'){
      expect(url.searchParams.get('frame')).toBe('3m');
      requests.push(before);
      const older=Array.from({length:50},(_,i)=>bar(before/minute-150+3*i,80,81,91,90));
      return route.fulfill({json:{instrumentId:url.searchParams.get('instrumentId'),bars:older,signals:[],oi:[],liq:[],
        history:{nextBefore:requests.length===1?older[0].openAt:null}}});
    }
    const data:Record<string,unknown>={
      session:{csrf:'test'},bootstrap:{cursor:0,settings:{version:1,effectiveAt:now,value:profile},workspace,sources:{},signals:[]},
      workspace,formations:list,'formations/bars':{bars},
      chart:{instrumentId:ids[0],bars:bars[ids[0]],signals:[],oi:[],liq:[],history:{nextBefore:null,asOf:now}},
    };
    return route.fulfill({json:data[new URL(route.request().url()).pathname.slice(5)]??[]});
  });
  const open=async()=>{
    await page.goto('/');
    await page.getByRole('navigation',{name:'Разделы',exact:true}).getByRole('button',{name:'Формации'}).click();
  };
  await open();
  const grid=page.locator('.formation-grid');
  await expect(grid.locator('.formation-summary')).toHaveText('3м');
  await expect(grid.getByRole('button',{name:'Тренды 2'})).toHaveAttribute('aria-pressed','true');
  expect(surgeQueries.at(-1)).toBe('1');
  await expect(grid.locator('[data-formation]')).toHaveCount(2);
  await expect(grid.locator('article > header + .chart')).toHaveCount(2);
  await expect(grid.locator('article header').filter({hasText:/%/})).toHaveCount(0);
  await expect(grid.locator('.chart-surface a[href*="tradingview.com"]')).toHaveCount(0);
  await expect(grid.locator('article').first()).toContainText('ETHUSDT');
  await grid.getByRole('button',{name:'Откат 1'}).click();
  await expect(grid.locator('article')).toContainText('BTCUSDT');
  const surface=grid.locator('.chart-surface');
  await expect(surface).toBeVisible();
  expect(requests).toEqual([]);
  const box=await surface.boundingBox();
  await page.mouse.move(box!.x+box!.width*.8,box!.y+box!.height*.5);
  for(let i=0;i<3;i++){await page.mouse.wheel(0,320);await page.waitForTimeout(300);}
  await expect.poll(()=>requests).toEqual([now-108*minute,now-258*minute]);
  // Only the archive has a row of adjacent red bodies. Check the actual canvas.
  await expect.poll(()=>surface.locator('tr:first-child > td:nth-child(2) > div > canvas:first-child').evaluate(el=>{
    const canvas=el as HTMLCanvasElement,{width,height}=canvas;
    const pixels=canvas.getContext('2d')!.getImageData(0,0,width,height).data;
    for(let y=0;y<height;y++){
      let n=0;
      for(let x=0;x<width;x++){
        const i=(y*width+x)*4;
        if(pixels[i]===240&&pixels[i+1]===110&&pixels[i+2]===120)n++;
      }
      if(n>50)return true;
    }
    return false;
  })).toBe(true);
  await grid.getByRole('button',{name:'Развернуть график BTCUSDT'}).click();
  const inspector=page.locator('.inspector');
  await expect(inspector.locator('[data-formation]')).toHaveCount(1);
  await inspector.getByRole('button',{name:'5м',exact:true}).click();
  await expect(inspector).toContainText('Тренд виден на 3м');
  await expect(inspector.locator('[data-formation]')).toHaveCount(0);
  await inspector.getByRole('button',{name:'Закрыть'}).click();
  await grid.getByRole('button',{name:'Все',exact:true}).click();
  await grid.getByRole('button',{name:'Фильтры'}).click();
  await page.getByLabel('Направление тренда').selectOption('up');
  const surge=page.getByLabel('Показывать тренды при всплеске оборота');
  await expect(surge).toBeChecked();
  await surge.uncheck();
  await page.getByLabel('Ход до экстремума').fill('15');
  await page.getByRole('button',{name:'Применить фильтры'}).click();
  await page.keyboard.press('Escape');
  await open();
  await expect(grid.locator('article')).toContainText('BTCUSDT');
  await expect(grid).toContainText('Рост ≥ 15%');
  expect(surgeQueries.at(-1)).toBe('0');
  await grid.getByRole('button',{name:'Фильтры'}).click();
  await expect(surge).not.toBeChecked();
  await page.getByRole('button',{name:'Сбросить',exact:true}).click();
  await expect(surge).toBeChecked();
});

test('formation stages, chart overlay, local settings and coverage',async({page})=>{
  const at=Math.floor(Date.now()/60000)*60000;
  const instrument='binance:usdt-perp:BTCUSDT';
  const pivot=(i:number)=>({at:at-(99-i)*60000,price:100+i/10,i,side:'support'});
  const bars=Array.from({length:100},(_,i)=>{
    const low=100+i/10+Math.abs(Math.sin(Math.PI*(i-20)/36))*3;
    return {openAt:pivot(i).at,low:String(low),high:'116',open:'114',close:'115',
      turnover:'20000',revision:0,final:i!==99,quality:'complete'};
  });
  const item={id:'a',instrument,stage:'formed',line:{a:pivot(20),b:pivot(56),slope:.1,side:'support'},
    contacts:[pivot(20),pivot(56),pivot(92)],age:78,score:91,points:{clean:24},distance:.4,
    turnover24h:20e6,turnover15:3e5,updatedAt:at,price:110,linePrice:109.9};
  const items=[item,{...item,id:'b',instrument:'bybit:usdt-perp:ETHUSDT',stage:'approach',contacts:item.contacts.slice(0,2),score:null}];
  const workspace={version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}};
  let writes=0,empty=false;
  const backfills:string[]=[];
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(()=>{}));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    if(route.request().method()==='PUT')writes++;
    if(url.pathname==='/api/chart'&&url.searchParams.get('panels')==='0'&&url.searchParams.has('before')){
      const id=url.searchParams.get('instrumentId')!;
      backfills.push(id);
      return route.fulfill({json:{instrumentId:id,bars:bars.map(b=>({...b,openAt:b.openAt-100*60000,final:true})),
        signals:[],oi:[],liq:[],history:{nextBefore:null}}});
    }
    const coverage={ready:1,total:2,stale:0,failed:0};
    const data:Record<string,unknown>={
      session:{csrf:'test'},bootstrap:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},workspace,sources:{},signals:[]},
      workspace,formations:{enabled:true,items:empty?[]:items,coverage:{binance:coverage,bybit:coverage},asOf:at},
      'formations/bars':{bars:Object.fromEntries(items.map(i=>[i.instrument,bars]))},
      chart:{instrumentId:instrument,bars,signals:[],oi:[],liq:[],status:'Наблюдение',history:{nextBefore:null,asOf:at}},
    };
    return route.fulfill({json:data[url.pathname.slice(5)]??[]});
  });
  const open=async()=>{
    await page.goto('/');
    await page.getByRole('navigation',{name:'Разделы',exact:true}).getByRole('button',{name:'Формации'}).click();
  };
  await open();
  const grid=page.locator('.formation-grid');
  await grid.getByRole('button',{name:/Наклонные/}).click();
  await expect(grid.getByRole('button',{name:/Сформированы/})).toHaveAttribute('aria-pressed','true');
  await expect(grid.locator('[data-formation]')).toHaveCount(1);
  await expect(grid.locator('article > header + .chart')).toBeVisible();
  await grid.getByRole('button',{name:'Развернуть график BTCUSDT'}).click();
  const inspector=page.locator('.inspector');
  await expect(inspector.locator('[data-formation]')).toHaveCount(1);
  await inspector.getByRole('button',{name:'5м',exact:true}).click();
  await expect(inspector.locator('[data-formation]')).toHaveCount(0);
  await expect(inspector).toContainText('Наклонная видна на 1м');
  await inspector.getByRole('button',{name:'Закрыть'}).click();
  await grid.getByRole('button',{name:'Расширенный график'}).click();
  await expect(page.locator('dialog [data-formation]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await grid.getByRole('button',{name:/Формируются/}).click();
  await expect(grid).toContainText('ETHUSDT');
  await expect(grid.locator('article > header + .chart')).toBeVisible();
  await expect(grid.locator('article')).not.toContainText('2 опоры');
  await expect(grid.locator('article header')).not.toContainText(/Поддержка|Сопротивление/);
  await grid.locator('.chart-surface').hover();
  await page.mouse.wheel(0,320);
  await expect.poll(()=>backfills).toEqual([items[1].instrument]);
  await grid.getByRole('button',{name:'Отметить флажком ETHUSDT'}).click();
  items[1]={...item,id:'b',instrument:items[1].instrument};
  await expect(grid.getByRole('button',{name:/Сформированы 2/})).toBeVisible({timeout:8000});
  await expect(grid.locator('article')).toHaveCount(0);
  await grid.getByRole('button',{name:/Сформированы/}).click();
  await expect(grid.locator('article')).toHaveCount(2);
  await expect(grid.getByRole('button',{name:'Снять флажок ETHUSDT'})).toBeVisible();
  const zoom=grid.getByRole('button',{name:/Масштаб графиков/});
  await expect(zoom).toHaveAttribute('aria-pressed','false');
  await zoom.click();
  await expect(zoom).toHaveAttribute('aria-pressed','true');
  const plots=grid.locator('.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child');
  const imageAt=(index:number)=>plots.nth(index).evaluate(el=>(el as HTMLCanvasElement).toDataURL());
  const box=await plots.first().boundingBox();
  await page.mouse.move(box!.x+box!.width*.6,box!.y+box!.height*.5);
  const beforeZoom=await imageAt(1);
  await page.mouse.wheel(0,-420);
  await expect.poll(()=>imageAt(1)).not.toEqual(beforeZoom);
  for(let i=0;i<3;i++){await page.mouse.wheel(0,320);await page.waitForTimeout(300);}
  await expect.poll(()=>backfills.slice(1).sort()).toEqual(items.map(i=>i.instrument).sort());
  await zoom.click();
  await grid.getByRole('button',{name:'9',exact:true}).click();
  await page.getByRole('button',{name:'Скринер',exact:true}).click();
  await page.getByRole('button',{name:'Формации',exact:true}).click();
  await expect(grid.getByRole('button',{name:'9',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const sections=page.getByRole('navigation',{name:'Разделы настроек'});
  await sections.getByRole('button',{name:'Биржи',exact:true}).click();
  const venue=page.getByRole('group',{name:'Биржи формаций'});
  await venue.getByRole('button',{name:'Bybit'}).click();
  await expect(venue.getByRole('button',{name:'Bybit'})).toHaveAttribute('aria-pressed','true');
  await sections.getByRole('button',{name:'Графики',exact:true}).click();
  const credit=page.getByRole('link',{name:'TradingView Lightweight Charts™'});
  await expect(credit).toHaveAttribute('href','https://www.tradingview.com/');
  await expect(credit).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('2025 TradingView, Inc.');
  const license=await page.getByRole('link',{name:'Apache 2.0'}).getAttribute('href');
  const response=await page.request.get(license!);
  expect(await response.text()).toContain('Apache License');
  await page.getByRole('spinbutton',{name:'Формации 2×2'}).fill('60');
  await page.getByRole('spinbutton',{name:'Формации 3×3'}).fill('30');
  await page.keyboard.press('Escape');
  await open();
  await expect(grid.getByRole('button',{name:'9',exact:true})).toHaveAttribute('aria-pressed','true');
  await grid.getByRole('button',{name:'4',exact:true}).click();
  await expect(grid.locator('article')).toHaveCount(1);
  await expect(grid.locator('article')).toContainText('ETHUSDT');
  await expect(grid).toContainText('1 из 2');
  // All fixture bodies share one price band, so a single row cuts through every candle.
  const count=()=>grid.locator('.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child').evaluate(el=>{
    const canvas=el as HTMLCanvasElement,{width,height}=canvas;
    const pixels=canvas.getContext('2d')!.getImageData(0,0,width,height).data;
    for(let y=0;y<height;y++){
      let runs=0,previous=false;
      for(let x=0;x<width;x++){
        const i=(y*width+x)*4;
        const green=pixels[i]===65&&pixels[i+1]===213&&pixels[i+2]===167;
        if(green&&!previous)runs++;
        previous=green;
      }
      if(runs>10)return runs;
    }
    return 0;
  });
  await expect.poll(count).toBe(60);
  await grid.getByRole('button',{name:'9',exact:true}).click();
  await expect.poll(count).toBe(30);
  await grid.getByRole('button',{name:'4',exact:true}).click();
  await expect.poll(count).toBe(60);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await sections.getByRole('button',{name:'Графики',exact:true}).click();
  await page.getByRole('spinbutton',{name:'Формации 2×2'}).clear();
  await expect(page.getByRole('spinbutton',{name:'Формации 3×3'})).toHaveValue('30');
  await page.keyboard.press('Escape');
  await expect.poll(count).toBe(100);
  await grid.getByRole('button',{name:'Фильтры'}).click();
  await expect(page.getByRole('combobox',{name:'Биржа'})).toHaveValue('bybit');
  await page.getByLabel('Оборот за 24 ч, USDT').fill('50000000');
  await page.getByRole('button',{name:'Применить фильтры'}).click();
  await page.keyboard.press('Escape');
  await expect(grid).toContainText('Нет совпадений');
  await open();
  await expect(grid).toContainText('Нет совпадений');
  expect(writes).toBe(0);
  empty=true;
  await open();
  await expect(grid).toContainText('Прогрев');
});

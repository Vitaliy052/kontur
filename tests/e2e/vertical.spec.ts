import {test,expect} from '@playwright/test';
import type {Locator,Page} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
test.skip(process.env.TEST_REPLAY!=='1','Requires tools/replay/check-browser.ts isolated server');

async function checkPriceRuler(page:Page,chart:Locator) {
  const area=await chart.boundingBox();
  expect(area).toBeTruthy();
  const {x,y,width,height}=area!;
  const startX=x+width*.42;
  const startY=y+height*.39;
  const ruler=chart.getByTestId('price-ruler');
  await page.mouse.move(startX,startY);
  await page.mouse.down({button:'middle'});
  await expect(ruler).toContainText('0,00');
  await expect(ruler.locator('span').first()).toHaveText('0 мин');
  await page.mouse.move(startX+width*.13,startY-height*.15,{steps:4});
  await expect(ruler).toHaveText(/^\+/);
  await expect(ruler.locator('span').first()).toHaveText(/^(?:\d+ ч(?: \d+ мин)?|\d+ мин)$/);
  await expect(ruler.locator('span').last()).toHaveText(/^(?:\d+(?:\.\d+)?[KMBT]?|—)$/);
  const selection=chart.locator('.chart-ruler-area');
  await expect(selection).toBeVisible();
  expect(Math.abs((await selection.boundingBox())!.x-startX)).toBeLessThan(2);
  if(process.env.TEST_RULER_SCREENSHOT) await page.screenshot({path:process.env.TEST_RULER_SCREENSHOT});
  await page.mouse.move(startX-width*.13,startY+height*.15,{steps:4});
  await expect(ruler).toHaveText(/^-/);
  await page.mouse.move(x-4,startY);
  await page.mouse.up({button:'middle'});
  await expect(ruler).toHaveCount(0);
}

test('ruler includes selected contiguous candles and leaves missing history and chart padding unknown',async({page})=>{
  const now=Date.now(),frame='3m',step=frameMs(frame),at=frameBucket(now,frame);
  const id='binance:usdt-perp:TURNSUSDT';
  const bars=[[0,'1000'],[1,'2000'],[3,'5000']].map(([slot,turnover])=>({openAt:at-(4-Number(slot))*step,
    open:'100',high:'104',low:'99',close:'102',turnover:String(turnover),final:true,quality:'complete',revision:1}));
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const sub=JSON.parse(String(raw));
    if(sub.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:1}));
  }));
  await page.route('**/api/**',route=>{
    switch(new URL(route.request().url()).pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:1,signals:[],sources:{},
        settings:{version:1,effectiveAt:now,value:profile},workspace:{version:1,value:{pins:[],size:9,exchanges:['binance']}}}});
      case '/api/watchlist':return route.fulfill({json:[{id,exchange:'binance',symbol:'TURNSUSDT',turnover24h:'55000000',
        priceChange24h:2,trades24h:150,volatility24h:5,natr5m:1.4}]});
      case '/api/chart':return route.fulfill({json:{instrumentId:id,bars,oi:[],liq:[],signals:[],status:'Наблюдение',
        history:{nextBefore:null,asOf:now}}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  await page.getByRole('group',{name:'Таймфрейм сетки'}).getByRole('button',{name:'3м',exact:true}).click();
  await page.locator('.market-grid-card').filter({hasText:'TURNSUSDT'}).getByRole('button',{name:/^Развернуть график/}).click();
  const dialog=page.getByRole('complementary',{name:'График инструмента'});
  const plot=dialog.locator('.chart-surface tr > td:nth-child(2) > div > canvas:first-child').first();
  const columns=()=>plot.evaluate(canvas=>{
    const node=canvas as HTMLCanvasElement;
    const bounds=node.getBoundingClientRect();
    const pixels=node.getContext('2d')!.getImageData(0,0,node.width,node.height).data;
    const counts=new Uint32Array(node.width);
    for(let i=0;i<pixels.length;i+=4)if(pixels[i]===65&&pixels[i+1]===213&&pixels[i+2]===167)counts[i/4%node.width]++;
    const centers:number[]=[];
    for(let x=0;x<counts.length;x++){
      if(counts[x]<20)continue;
      const start=x;
      while(counts[x+1]>=20)x++;
      centers.push(bounds.x+((start+x+1)/2)*bounds.width/node.width);
    }
    return centers;
  });
  await expect(plot).toBeVisible();
  await expect.poll(async()=> (await columns()).length).toBe(3);
  const [left,middle,right]=await columns();
  const area=(await plot.boundingBox())!;
  const y=area.y+area.height*.37,padding=right+(right-middle)*1.5;
  const ruler=dialog.getByTestId('price-ruler');
  const turnover=ruler.locator('span').last();
  for(const [from,to,amount] of [[left,left,'1K'],[left,middle,'3K'],[middle,right,'—'],[right,left,'—'],[right,right,'5K'],[padding,padding,'—']] as const){
    await page.mouse.move(from,y);
    await page.mouse.down({button:'middle'});
    await page.mouse.move(to,y-10);
    await expect(turnover).toHaveText(amount);
    await page.mouse.up({button:'middle'});
  }
});

test('private dashboard renders the replayed Binance signal and candlestick chart',async({page})=>{
  // Keep the drawing gesture points clear of compact chart controls.
  await page.setViewportSize({width:1440,height:1150});
  let earlierPages=0;
  page.on('response',response=>{
    const url=new URL(response.url());
    if(response.ok()&&url.pathname==='/api/chart'&&url.searchParams.has('before')) earlierPages++;
  });
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Контур'})).toBeVisible();
  await page.getByLabel('Пароль владельца').fill(process.env.TEST_OWNER_PASSWORD??'kontur-local-owner-test');
  await page.getByRole('button',{name:'Войти'}).click();
  const card=page.getByTestId('signal-card').filter({hasText:'SOLUSDT'});
  await expect(card).toBeVisible({timeout:20_000});
  await expect(card).toContainText('400 000',{ignoreCase:true});
  await expect(card.locator('canvas').first()).toBeVisible();
  await expect(card).toContainText('Binance');
  await checkPriceRuler(page,card.locator('.chart'));
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Горячие клавиши',exact:true}).click();
  const rayShortcut=page.getByRole('dialog',{name:'Настройки'}).getByRole('textbox',{name:'Горизонтальный луч',exact:true});
  await rayShortcut.press('KeyX');
  await expect(rayShortcut).toHaveValue('X');
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  const toolset=card.getByRole('group',{name:'Инструменты рисования'});
  await toolset.getByRole('button',{name:'Скрыть инструменты'}).click();
  await expect(toolset.getByRole('button',{name:'Прямоугольник'})).toHaveCount(0);
  await toolset.getByRole('button',{name:'Показать инструменты'}).click();
  const plot=card.locator('.chart-surface tr > td:nth-child(2) > div > canvas:first-child').first();
  const box=(await plot.boundingBox())!;
  const x=box.x+box.width*.55,y=box.y+box.height*.4;
  await page.mouse.move(x,y);
  const pixels=()=>plot.evaluate(canvas=>(canvas as HTMLCanvasElement).toDataURL());
  const beforeRay=await pixels();
  await page.keyboard.press('KeyX');
  await expect(toolset.getByRole('button',{name:'Горизонтальный луч'})).toHaveAttribute('aria-pressed','true');
  await expect.poll(async()=>await pixels()!==beforeRay).toBe(true);
  const level=page.waitForResponse(res=>res.url().endsWith('/api/drawings')&&res.request().method()==='POST');
  await page.mouse.click(x,y);
  const savedLevel=await (await level).json();
  expect(savedLevel.value).toMatchObject({kind:'ray',color:'white',from:{time:expect.any(Number),price:expect.any(String)}});
  await expect(toolset.getByRole('button',{name:'Горизонтальный луч'})).toHaveAttribute('aria-pressed','false');
  const rayThickness=()=>plot.evaluate((element,anchor)=>{
    const canvas=element as HTMLCanvasElement,area=canvas.getBoundingClientRect();
    const px=Math.round((anchor.x-area.x)*canvas.width/area.width);
    const py=Math.round((anchor.y-area.y)*canvas.height/area.height);
    const strip=canvas.getContext('2d')!.getImageData(px,py-6,1,13).data;
    let visible=0;
    for(let i=0;i<strip.length;i+=4) if(strip[i]>140&&strip[i+1]>140&&strip[i+2]>140) visible++;
    return visible;
  },{x:x+26,y});
  await page.mouse.move(x+12,y+20);
  await expect.poll(rayThickness).toBeGreaterThan(0);
  const normalRay=await rayThickness();
  await page.mouse.move(x+12,y);
  await expect.poll(rayThickness).toBeGreaterThan(normalRay);
  await page.mouse.move(x+12,y+20);
  await expect.poll(rayThickness).toBe(normalRay);
  const eraseLevel=page.waitForResponse(res=>res.url().endsWith('/api/drawings/'+savedLevel.id)&&res.request().method()==='DELETE');
  await page.mouse.click(x+12,y,{button:'right'});
  expect((await eraseLevel).status()).toBe(204);
  await toolset.getByRole('button',{name:'Фиолетовый цвет'}).click();
  await toolset.getByRole('button',{name:'Трендовая линия'}).click();
  const trendPlot=(await plot.boundingBox())!;
  await page.mouse.click(trendPlot.x+trendPlot.width*.4,trendPlot.y+trendPlot.height*.33);
  await expect(card.locator('.drawing-hint:not(.error)')).toHaveCount(0);
  const beforeTrend=await pixels();
  await page.mouse.move(trendPlot.x+trendPlot.width*.75,trendPlot.y+trendPlot.height*.57);
  await expect.poll(async()=>await pixels()!==beforeTrend).toBe(true);
  await page.keyboard.press('Escape');
  await expect(toolset.getByRole('button',{name:'Трендовая линия'})).toHaveAttribute('aria-pressed','false');
  await toolset.getByRole('button',{name:'Прямоугольник'}).click();
  const rectanglePlot=(await plot.boundingBox())!;
  const rectangle=page.waitForResponse(res=>res.url().endsWith('/api/drawings')&&res.request().method()==='POST');
  await page.mouse.click(rectanglePlot.x+rectanglePlot.width*.4,rectanglePlot.y+rectanglePlot.height*.35);
  await expect(card.locator('.drawing-hint:not(.error)')).toHaveCount(0);
  await page.mouse.click(rectanglePlot.x+rectanglePlot.width*.75,rectanglePlot.y+rectanglePlot.height*.62);
  const savedRectangle=await (await rectangle).json();
  expect(savedRectangle.value).toMatchObject({kind:'rectangle',color:'indigo'});
  await card.locator('.chart').hover({position:{x:120,y:65}});
  await page.mouse.wheel(0,5000);
  await expect.poll(()=>earlierPages).toBeGreaterThan(0);
  const snapshot=page.waitForResponse(response=>response.url().includes('archive=1')&&response.url().includes('at='));
  await card.getByRole('button',{name:/Всплеск объёма/}).click();
  expect((await snapshot).ok()).toBe(true);
  const inspector=page.getByRole('complementary',{name:'График инструмента'});
  await expect(inspector.getByRole('button',{name:'На момент события'})).toHaveAttribute('aria-pressed','true');
  await expect(inspector.getByRole('group',{name:'Таймфрейм раскрытого графика'}).getByRole('button')).toHaveCount(7);
  await expect(inspector.locator('.chart-event-guide')).toBeVisible();
  await expect(inspector.locator('.drawings')).toHaveCount(0);
  await inspector.getByRole('button',{name:'Закрыть',exact:true}).click();
  await card.getByRole('button',{name:'Закрепить SOLUSDT'}).click();
  await expect(card.getByRole('button',{name:'Открепить SOLUSDT'})).toBeVisible();
  await page.getByRole('button',{name:'2×2'}).click();
  await expect(page.getByRole('button',{name:'2×2'})).toHaveAttribute('aria-pressed','true');
  await card.getByRole('button',{name:'Развернуть график SOLUSDT'}).click();
  const panel=page.getByRole('complementary',{name:'График инструмента'});
  await expect(panel.locator('canvas').first()).toBeVisible();
  await checkPriceRuler(page,panel.locator('.chart'));
  await panel.getByRole('button',{name:'Горизонтальный луч',exact:true}).click();
  await expect(panel.getByRole('textbox',{name:'Цена луча'})).toHaveCount(0);
  const rayPlot=(await panel.locator('.chart-surface tr > td:nth-child(2) > div > canvas:first-child').first().boundingBox())!;
  const enteredRay=page.waitForResponse(res=>res.url().endsWith('/api/drawings')&&res.request().method()==='POST');
  await page.mouse.click(rayPlot.x+rayPlot.width*.6,rayPlot.y+rayPlot.height*.4);
  const savedRay=await (await enteredRay).json();
  expect(savedRay.value).toMatchObject({kind:'ray',from:{price:expect.any(String)}});
  await expect(panel.getByRole('textbox',{name:'Цена луча'})).toHaveCount(0);
  await expect(panel.locator('.drawings')).toHaveCount(0);
  await panel.getByRole('button',{name:'Закрыть'}).click();
  await page.getByRole('button',{name:'Листинги',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Календарь листингов',exact:true})).toHaveCount(1);
  await page.getByRole('button',{name:'Скринер',exact:true}).click();
  const loadedDrawings=page.waitForResponse(res=>{
    const url=new URL(res.url());
    return url.pathname==='/api/drawings'&&url.searchParams.get('instrumentId')==='binance:usdt-perp:SOLUSDT'&&res.request().method()==='GET'&&res.ok();
  });
  await page.reload();
  await expect(page.getByRole('button',{name:'2×2'})).toHaveAttribute('aria-pressed','true');
  await expect(card.getByRole('button',{name:'Открепить SOLUSDT'})).toBeVisible();
  await card.getByRole('button',{name:'Развернуть график SOLUSDT'}).click();
  expect(await (await loadedDrawings).json()).toEqual(expect.arrayContaining([savedRay,savedRectangle]));
  if(process.env.TEST_SCREENSHOT) await page.screenshot({path:process.env.TEST_SCREENSHOT});
  const {csrf}=await (await page.request.get('/api/session')).json();
  for(const drawing of [savedRay,savedRectangle]) {
    const deleted=await page.request.delete('/api/drawings/'+drawing.id,{
      headers:{origin:new URL(page.url()).origin,'x-csrf-token':csrf},data:{expectedVersion:drawing.version},
    });
    expect(deleted.status()).toBe(204);
  }
  await panel.getByRole('button',{name:'Закрыть'}).click();
  await card.getByRole('button',{name:'Открепить SOLUSDT'}).click();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'Настройки'});
  await settings.getByRole('button',{name:'Account',exact:true}).click();
  await settings.getByRole('button',{name:'Выйти',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Контур'})).toBeVisible();
});

import {expect,test,type Locator,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

const at=Date.UTC(2026,11,4,12);
const coins=['BTC','ETH','SOL','ZEC','SUI','LINK','AVAX','AAVE','NEAR'];
const ids=coins.map(symbol=>'binance:usdt-perp:'+symbol+'USDT');
const output='output/chart-history-repair-2/design-B';
function chart(id:string,frame:ChartFrame,end=at){
  const bars=Array.from({length:180},(_,i)=>{
    const open=100+i*.025+Math.sin(i*.18)*.65,close=open+Math.sin(i*1.7)*.28;
    return {openAt:frameBucket(end,frame)-(179-i)*frameMs(frame),open:open.toFixed(2),close:close.toFixed(2),high:(Math.max(open,close)+.2).toFixed(2),low:(Math.min(open,close)-.2).toFixed(2),turnover:String(12000+Math.abs(Math.sin(i))*18000),quality:'complete',revision:0,final:true};
  });
  return {instrumentId:id,tickSize:'0.01',bars,oi:bars.map(bar=>({time:bar.openAt,base:String(1500000+(bar.openAt-at)/60000*2+Math.sin((bar.openAt-at)/60000*.02)*100),mark:'100',markAt:bar.openAt})),liq:[],signals:[],status:'Наблюдение',history:{nextBefore:null,asOf:end}};
}

async function fixture(page:Page,theme:string,pins=ids){
  await page.addInitScript(theme=>localStorage.setItem('kontur.theme',theme),theme);
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
    if(message.type==='chart.subscribe')for(const id of message.ids)socket.send(JSON.stringify({type:'chart.snapshot',generation:message.generation,chart:chart(id,'3m')}));
  }));
  let workspace={version:1,value:{pins,size:9,exchanges:[...new Set(pins.map(id=>id.split(':')[0]))],marketExchanges:['binance']}};
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'spacing-fixture'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,workspace,settings:{version:1,effectiveAt:at,value:profile},signals:[],sources:{}}});
      case '/api/workspace':workspace={version:workspace.version+1,value:route.request().postDataJSON().value};return route.fulfill({json:workspace});
      case '/api/watchlist':return route.fulfill({json:url.searchParams.get('exchange')==='bybit'?[]:coins.map((symbol,i)=>({id:ids[i],exchange:'binance',symbol:symbol+'USDT',turnover24h:'55000000',priceChange24h:6-i*.2,trades24h:15000,volatility24h:7,natr5m:.82}))});
      case '/api/instrument-metrics':return route.fulfill({json:{turnover24h:'55000000',priceChange24h:6,natr5m:.82,correlationBtc:.87,funding:{rate:.0001,nextAt:at+7200000}}});
      case '/api/chart':{
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        const end=Number(url.searchParams.get('at'))||at;
        return route.fulfill({json:chart(url.searchParams.get('instrumentId')!,frame,end)});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
}

async function layout(page:Page,cards:Locator,grid?:Locator){
  await expect(cards.first().locator('.chart-surface canvas').first()).toBeVisible();
  for(const card of await cards.all())await expect.soft(card).toHaveCSS('border-radius','4px',{timeout:100});
  if(grid){
    await expect.soft(grid).toHaveCSS('gap','4px',{timeout:100});
    const distances=await cards.evaluateAll(nodes=>{
      const rects=nodes.map(node=>node.getBoundingClientRect());
      const first=rects[0],right=rects.find(rect=>Math.abs(rect.top-first.top)<1&&rect.left>first.left+1),below=rects.find(rect=>Math.abs(rect.left-first.left)<1&&rect.top>first.top+1);
      return {horizontal:right?right.left-first.right:null,vertical:below?below.top-first.bottom:null};
    });
    for(const distance of Object.values(distances))if(distance!==null)expect.soft(distance).toBeCloseTo(4,0);
  }
  expect.soft(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const bounds=await cards.evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width};}));
  const width=page.viewportSize()!.width;
  for(const bound of bounds){expect.soft(bound.left).toBeGreaterThanOrEqual(0);expect.soft(bound.right).toBeLessThanOrEqual(width);expect.soft(bound.width).toBeGreaterThan(250);}
}

for(const width of [1280,380])for(const theme of ['dark','light'])test(`B chart spacing ${width}px ${theme}`,async({page})=>{
  test.setTimeout(60_000);
  await mkdir(output,{recursive:true});
  await page.setViewportSize({width,height:1000});
  const failures:string[]=[];page.on('pageerror',error=>failures.push(error.message));
  await fixture(page,theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  const shot=async(name:string)=>{await page.screenshot({path:`${output}/${process.env.SPACING_PHASE??'green'}-${width}-${theme}-${name}.png`,fullPage:true});};
  await nav.getByRole('button',{name:'Скринер',exact:true}).click();
  await expect(page.locator('.signal-card')).toHaveCount(width>1050?9:2);
  await layout(page,page.locator('.signal-card'),page.locator('.tiles'));
  await expect(page.locator('.signal-card').first()).toHaveCSS('background-color',theme==='dark'?'rgb(9, 10, 11)':'rgb(255, 255, 255)');
  await expect(page.locator('.signal-card').first()).toHaveCSS('border-top-width','1px');
  await shot('screener');
  await page.getByRole('group',{name:'Сетка',exact:true}).getByRole('button',{name:'2×2',exact:true}).click();
  await expect(page.locator('.signal-card')).toHaveCount(width>1050?4:2);
  await layout(page,page.locator('.signal-card'),page.locator('.tiles'));
  await shot('screener-four');
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  const cards=page.locator('.market-grid-card');
  await expect(cards).toHaveCount(width>1050?9:2);
  await layout(page,cards,page.locator('.market-grid-plots'));
  await shot('market');
  await cards.first().getByRole('button',{name:'Расширенный график',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Расширенный график инструмента'});
  await expect(dialog.locator('.watch-plot')).toHaveCount(4);
  await expect.soft(dialog).toHaveCSS('border-radius','4px',{timeout:100});
  await layout(page,dialog.locator('.watch-plot'),dialog.locator('.watch-plots'));
  await shot('expanded');
  await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();
  await cards.first().getByRole('button',{name:/^Развернуть график/}).click();
  const single=page.getByRole('complementary',{name:'График инструмента'});
  await layout(page,single);
  await shot('single');
  await single.getByRole('button',{name:'Закрыть',exact:true}).click();
  await nav.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  await expect(page.locator('.watch-main .watch-plot')).toHaveCount(4);
  await layout(page,page.locator('.watch-main .watch-plot'),page.locator('.watch-main .watch-plots'));
  await shot('watch-four');
  await expect(page.locator('.watch-heading .watch-picker')).toHaveCount(0);
  await page.getByRole('button',{name:'Настройки списка наблюдения'}).click();
  await page.locator('.watch-layout-settings summary').click();
  await page.locator('.watch-layout-settings').getByRole('button',{name:'Один график',exact:true}).click();
  await page.getByRole('button',{name:'Закрыть настройки списка'}).click();
  await expect(page.locator('.watch-main .watch-plot')).toHaveCount(1);
  await layout(page,page.locator('.watch-main .watch-plot'),page.locator('.watch-main .watch-plots'));
  await shot('watch-one');
  expect(failures).toEqual([]);
});

test('one multi-TF layout follows the watchlist across every chart entry point',async({page})=>{
  await fixture(page,'dark');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const expanded=page.locator('.expanded-instrument');
  const plots=expanded.locator('.watch-plot');
  await button('Список наблюдения').click();
  await expect(page.locator('.watch-main .watch-plot')).toHaveCount(4);
  await expect(button('Расширенный график')).toHaveCount(0);
  await button('Настройки списка наблюдения').click();
  const settings=page.locator('.watch-layout-settings');
  await settings.locator('summary').click();
  await settings.getByRole('button',{name:'Два рядом',exact:true}).click();
  await settings.locator('.layout-frames select').first().selectOption('4h');
  await button('Закрыть настройки списка').click();
  await expect(page.locator('.watch-main .watch-plot')).toHaveCount(2);
  await button('Развернуть 4 часа').click();
  await button('Мульти-ТФ').click();
  await expect(plots).toHaveCount(2);
  await expanded.getByRole('button',{name:'Закрыть',exact:true}).click();
  for(const [name,card] of [['Сетка','.market-grid-card'],['Скринер','.signal-card']]){
    await button(name).click();
    await page.locator(card).first().getByRole('button',{name:'Расширенный график'}).click();
    await expect(plots).toHaveCount(2);
    await expect(plots.first()).toHaveAttribute('aria-label','4 часа');
    await expect(expanded.locator('.watch-plots')).toHaveCSS('grid-template-areas','"a b"');
    if(name==='Скринер'){
      await button('Расположение графиков').click();
      await button('Один слева и два справа').click();
      await expect(plots).toHaveCount(3);
    }
    await expanded.getByRole('button',{name:'Закрыть',exact:true}).click();
  }
  await page.reload();
  await button('Список наблюдения').click();
  await expect(page.locator('.watch-main .watch-plots')).toHaveCSS('grid-template-areas','"a b" "a c"');
  await expect(page.locator('.watch-main .watch-plot').first()).toHaveAttribute('aria-label','4 часа');
});

test('legacy layout keeps the visible watchlist and saves the other grid as a preset',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('kontur.layouts',JSON.stringify({
    watch:{pattern:2},expanded:{pattern:9},linked:false,smoothness:80
  })));
  await fixture(page,'dark');
  await page.locator('.signal-card').first().getByRole('button',{name:'Расширенный график'}).click();
  const dialog=page.locator('.expanded-instrument');
  await expect(dialog.locator('.watch-plots')).toHaveCSS('grid-template-areas','"a" "b"');
  await dialog.getByRole('button',{name:'Расположение графиков'}).click();
  await dialog.getByRole('button',{name:'Прежняя сетка мульти-ТФ'}).click();
  await expect(dialog.locator('.watch-plot')).toHaveCount(6);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('kontur.layouts')!).smoothness)).toBe(80);
});

test('favorites sidebar starts closed and shares flags, search and chart navigation',async({page},info)=>{
  await page.setViewportSize({width:1480,height:940});
  await fixture(page,'dark');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const toggle=button('Избранное');
  const rail=page.locator('#rail');
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  await expect(rail).toBeHidden();
  await button('2×2').click();
  await button('Отметить флажком BTCUSDT').click();
  await toggle.click();
  await expect(rail.locator('.spark')).toBeVisible();
  await button('Добавить монету').click();
  await page.getByLabel('Поиск по монетам').fill('eth');
  await rail.getByRole('button',{name:'Отметить флажком ETHUSDT'}).click();
  await button('К избранному').click();
  await expect(rail.locator('.spark')).toHaveCount(2);
  await expect(page.locator('.tiles')).toHaveCSS('gap','4px');
  await page.screenshot({path:info.outputPath('favorites.png')});
  await rail.getByRole('button',{name:/Открыть ETHUSDT/}).click();
  await button('Мульти-ТФ').click();
  await button('Следующая монета').click();
  await expect(page.locator('.expanded-instrument h2')).toContainText('BTC');
  await button('Закрыть').click();
  await button('Сетка').click();
  await expect(rail.locator('.rail-row')).toHaveCount(2);
  await rail.getByRole('button',{name:'Снять флажок ETHUSDT'}).click();
  await expect(page.locator('.market-grid-card').getByRole('button',{name:'Отметить флажком ETHUSDT'})).toBeVisible();
  await button('Свернуть избранное').click();
  await expect(rail).toBeHidden();
  await page.locator('.market-grid-card .chart-surface').first().dblclick();
  await expect(page.locator('.expanded-instrument')).toBeVisible();
  await button('Закрыть').click();
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  await expect(toggle).toHaveText(/1/);
});

test('mobile favorites open over the grid and close without changing chart widths',async({page})=>{
  await page.setViewportSize({width:380,height:840});
  await fixture(page,'dark');
  const toggle=page.getByRole('button',{name:'Избранное',exact:true});
  const first=page.locator('.signal-card').first();
  const width=(await first.boundingBox())!.width;
  await toggle.click();
  const rail=page.locator('#rail');
  await expect(rail).toHaveCSS('width','274px');
  await expect(rail.getByRole('button',{name:'Добавить монету'})).toBeVisible();
  expect((await first.boundingBox())!.width).toBe(width);
  await expect(page.locator('.rail-veil')).toHaveCSS('width','368px');
  await page.mouse.click(350,350);
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  await expect(rail).toBeHidden();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(380);
});

test('legacy linked layouts retain the grid that was visible in the watchlist',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('kontur.layouts',JSON.stringify({
    watch:{pattern:0},expanded:{pattern:4,x:.65,frames:['1h','4h','1d']},linked:true
  })));
  await fixture(page,'dark');
  await page.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const plots=page.locator('.watch-main .watch-plots');
  await expect(plots).toHaveCSS('grid-template-areas','"a b" "a c"');
  await expect(plots.locator('.watch-plot').first()).toHaveAttribute('aria-label','1 час');
  await expect(plots.locator('.layout-divider.x')).toHaveCSS('left',/px$/);
  expect(await plots.locator('.layout-divider.x').evaluate(node=>(node as HTMLElement).style.left)).toBe('65%');
});

test('workspace sessions, ruler, profiles, chart export and navigation',async({page},info)=>{
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  await fixture(page,'indigo');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('Торговые сессии').click();
  await expect(page.locator('.session-row')).toHaveCount(5);
  await page.screenshot({path:info.outputPath('sessions.png')});
  await page.keyboard.press('Escape');
  await page.locator('.signal-card').first().getByRole('button',{name:'Расширенный график'}).click();
  const dialog=page.locator('.expanded-instrument');
  await dialog.getByRole('button',{name:'Расположение графиков'}).click();
  await dialog.getByRole('button',{name:'Один слева и два справа'}).click();
  await expect(dialog.locator('.watch-plot')).toHaveCount(3);
  const surface=dialog.locator('.chart-surface').first();
  await expect(surface).toBeVisible();
  const box=(await surface.boundingBox())!;
  const move=(x:number,y:number)=>page.mouse.move(box.x+box.width*x,box.y+box.height*y);
  await move(.4,.4);
  await expect(surface.locator('.cursor-percent')).toBeVisible();
  await expect(dialog.locator('.sibling-crosshair:visible')).toHaveCount(2);
  await page.mouse.down({button:'middle'});
  await move(.62,.54);
  await expect(surface.locator('.cursor-percent')).toBeHidden();
  await expect(dialog.getByTestId('price-ruler')).toHaveText(/св\..*Объём.*USDT/);
  await page.screenshot({path:info.outputPath('ruler.png')});
  await page.mouse.up({button:'middle'});
  const png=page.waitForEvent('download');
  await dialog.getByRole('button',{name:'Снимок графика'}).first().click({modifiers:['Shift']});
  expect((await png).suggestedFilename()).toMatch(/png$/);
  await dialog.getByRole('button',{name:'Следующая монета'}).click();
  await expect(dialog.getByRole('heading').first()).toContainText('ETH');
  await expect(dialog.locator('.watch-plot')).toHaveCount(3);
  await button('Закрыть').click();
  await button('Настройки').click();
  await button('Графики').click();
  await page.getByPlaceholder('Название профиля').first().fill('Быстрый');
  await button('Сохранить профиль').first().click();
  await page.screenshot({path:info.outputPath('layout.png')});
  await button('Оформление').click();
  await expect(page.getByRole('radio')).toHaveCount(9);
  await page.getByRole('radio',{name:'Моно',exact:true}).check();
  await page.screenshot({path:info.outputPath('themes.png')});
  await expect(page.locator('html')).toHaveAttribute('data-theme','mono');
  expect(errors).toEqual([]);
});

test('CoinGlass opens the selected perpetual in a new tab from all chart views',async({page})=>{
  const base='https://www.coinglass.com/tv/ru/';
  await page.context().route('https://www.coinglass.com/**',r=>r.fulfill({contentType:'text/html',body:'<title>CoinGlass</title>'}));
  await fixture(page,'dark',[ids[0],'bybit:usdt-perp:1000PEPEUSDT']);
  const check=async(container:Locator,contract:string)=>{
    const link=container.getByRole('link',{name:/CoinGlass/});
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href',base+contract);
    await expect(link).toHaveAttribute('target','_blank');
    return link;
  };
  const card=page.locator('.signal-card').first();
  const link=await check(card,'Binance_BTCUSDT');
  const popup=page.waitForEvent('popup');
  await link.click();
  const tab=await popup;
  await expect(tab).toHaveURL(base+'Binance_BTCUSDT');
  expect(await tab.evaluate(()=>window.opener===null)).toBe(true);
  await tab.close();
  await card.getByRole('button',{name:'Расширенный график'}).click();
  const dialog=page.locator('.expanded-instrument');
  await check(dialog,'Binance_BTCUSDT');
  await dialog.getByRole('button',{name:'Следующая монета'}).click();
  await check(dialog,'Bybit_1000PEPEUSDT');
  await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();
  await card.getByRole('button',{name:/^Развернуть график/}).click();
  const single=page.getByRole('complementary',{name:'График инструмента'});
  await check(single,'Binance_BTCUSDT');
  await single.getByRole('button',{name:'Закрыть',exact:true}).click();
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  await check(page.locator('.market-grid-card').first(),'Binance_BTCUSDT');
  await nav.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  await check(page.locator('.watch-heading'),'Binance_BTCUSDT');
});

for(const height of [720,1000])test(`middle drag keeps the crosshair clear of the measurement at ${height}px`,async({page},info)=>{
  await page.setViewportSize({width:1280,height});
  await fixture(page,'dark');
  const card=page.locator('.signal-card').first();
  const surface=card.locator('.chart-surface');
  const crosshair=surface.locator('.chart-crosshair-center');
  const percent=surface.locator('.cursor-percent');
  const ruler=card.getByTestId('price-ruler');
  await expect(surface.locator('canvas').first()).toBeVisible();
  await surface.hover();
  const bounds=(await surface.boundingBox())!;
  const x=Math.round(bounds.x+bounds.width*.45);
  const move=(ratio:number)=>page.mouse.move(x,Math.round(bounds.y+bounds.height*ratio),{steps:4});
  await move(.36);
  await expect(percent).toBeVisible();
  await page.mouse.down({button:'middle'});
  for(const ratio of [.45,.94,.06]){
    await move(ratio);
    await expect(ruler).toHaveText(ratio>.36?/^-/:/^\+/);
    await expect(crosshair).toBeVisible();
    await expect(surface).toHaveCSS('cursor','none');
    await expect(card.locator('.drawing-tools')).toBeHidden();
    if(ratio!==.94)await expect.poll(async()=>{
      const point=(await crosshair.boundingBox())!;
      return Math.abs(point.y+point.height/2-Math.round(bounds.y+bounds.height*ratio));
    }).toBeLessThan(1);
    await expect(percent).toBeHidden();
    await expect.poll(async()=>{
      const point=(await crosshair.boundingBox())!,box=(await ruler.boundingBox())!;
      return (box.y+box.height<point.y||box.y>point.y+point.height||box.x+box.width<point.x||box.x>point.x+point.width)
        &&box.y>=bounds.y&&box.y+box.height<=bounds.y+bounds.height;
    }).toBe(true);
    await card.screenshot({path:info.outputPath('measurement-'+ratio+'.png')});
  }
  await move(.4);
  await page.mouse.up({button:'middle'});
  await expect(ruler).toHaveCount(0);
  await expect(percent).toBeVisible();
});

test('flags follow the instrument across screener, grid and watchlist',async({page})=>{
  await fixture(page,'dark');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('Отметить флажком ETHUSDT').click();
  await button('Сетка').click();
  await expect(button('Снять флажок ETHUSDT')).toHaveAttribute('aria-pressed','true');
  await button('Отметить флажком SOLUSDT').click();
  await button('Список наблюдения').click();
  await expect(page.locator('.watch-heading')).toContainText('SOLUSDT');
  await button('Избранное').click();
  await expect(page.locator('.watch-table tbody tr')).toHaveCount(2);
  await button('Снять флажок ETHUSDT').click();
  await expect(page.locator('.watch-table tbody tr')).toHaveCount(1);
  await page.reload();
  await button('Скринер').click();
  await expect(button('Отметить флажком ETHUSDT')).toBeVisible();
  await expect(button('Снять флажок SOLUSDT')).toBeVisible();
});

test('volume follows the candle and wheel smoothness persists',async({page},info)=>{
  await page.setViewportSize({width:1440,height:940});
  await fixture(page,'dark');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const settings=async()=>{
    await button('Настройки').click();
    await button('Графики').click();
  };
  await settings();
  const slider=page.getByRole('slider',{name:'Плавность масштаба'});
  await expect(slider).toHaveValue('50');
  await slider.press('End');
  await expect(slider).toHaveValue('100');
  await page.screenshot({path:info.outputPath('slider.png')});
  await page.reload();
  await settings();
  await expect(slider).toHaveValue('100');
  await page.keyboard.press('Escape');
  const card=page.locator('.signal-card').first();
  const surface=card.locator('.chart-surface');
  const volume=surface.locator('.cursor-volume');
  await surface.hover();
  await expect(volume).toHaveText(/USDT/);
  const a=await volume.textContent();
  const box=(await surface.boundingBox())!;
  await page.mouse.move(box.x+box.width*.72,box.y+box.height*.38);
  await expect(volume).not.toHaveText(a!);
  await expect(volume).toBeVisible();
  await card.screenshot({path:info.outputPath('volume.png')});
  await page.mouse.down({button:'middle'});
  await expect(volume).toBeHidden();
  await page.mouse.up({button:'middle'});
  await expect(volume).toBeVisible();
  await page.mouse.wheel(0,-100);
  await expect(surface).toHaveAttribute('data-zooming','true');
  await expect(surface).not.toHaveAttribute('data-zooming','true');
  await settings();
  await slider.press('Home');
  await expect(slider).toHaveValue('0');
  await button('Сбросить до 50%').click();
  await expect(slider).toHaveValue('50');
});

test('smoothing adds intermediate frames without changing wheel distance',async({page})=>{
  await page.setViewportSize({width:1440,height:940});
  await fixture(page,'dark',[ids[0]]);
  const sample=async(smoothness:number)=>{
    await page.evaluate(value=>localStorage.setItem('kontur.layouts',JSON.stringify({smoothness:value})),smoothness);
    await page.reload();
    const plot=page.locator('.signal-card .chart-surface tr:first-child > td:nth-child(2) canvas').first();
    await page.locator('.signal-card .chart-surface').hover();
    return plot.evaluate(async node=>{
      const canvas=node as HTMLCanvasElement;
      const surface=canvas.closest<HTMLElement>('.chart-surface')!;
      const paint=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
      await paint();await paint();
      const bounds=canvas.getBoundingClientRect();
      const images=new Set([canvas.toDataURL()]);
      canvas.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:bounds.left+bounds.width*.6,
        clientY:bounds.top+bounds.height*.5,deltaY:-150}));
      while(surface.dataset.zooming){
        await paint();
        images.add(canvas.toDataURL());
      }
      await paint();
      return {changes:images.size-1,final:canvas.toDataURL()};
    });
  };
  const instant=await sample(0);
  const smooth=await sample(100);
  expect(instant.changes).toBe(1);
  expect(smooth.changes).toBeGreaterThan(2);
  expect(smooth.final===instant.final).toBe(true);
  await page.emulateMedia({reducedMotion:'reduce'});
  expect((await sample(100)).changes).toBe(1);
});

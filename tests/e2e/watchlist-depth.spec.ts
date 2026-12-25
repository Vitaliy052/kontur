import {expect,test} from '@playwright/test';
import type {Locator,WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

const id='binance:usdt-perp:BTCUSDT';
const at=Date.UTC(2026,10,26,12,1,10);
const chart={instrumentId:id,signals:[],oi:[],liq:[],status:'Наблюдение'};
const frames=['1м','5м','15м','1 час'];
const plot=(container:Locator)=>container.locator('.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child');

function bars(frame:ChartFrame,limit:number) {
  return Array.from({length:Math.min(310,limit)},(_,i)=>({
    openAt:frameBucket(at,frame)-(Math.min(310,limit)-1-i)*frameMs(frame),open:'100',high:'110',low:'99',close:'103',
    turnover:'20000',quality:'complete',revision:0,final:i<Math.min(310,limit)-1,
  }));
}

const candleCount=(container:Locator)=>plot(container).evaluate(el=>{
  const canvas=el as HTMLCanvasElement;
  const {width,height}=canvas;
  const data=canvas.getContext('2d')!.getImageData(0,0,width,height).data;
  // The upper tips of the equal-height wicks distinguish individual candles.
  for(let y=0;y<height;y++) {
    let runs=0,previous=false;
    for(let x=0;x<width;x++) {
      const i=(y*width+x)*4;
      const green=data[i]===65&&data[i+1]===213&&data[i+2]===167;
      if(green&&!previous) runs++;
      previous=green;
    }
    if(runs) return runs;
  }
  return 0;
});

test('one saved candle depth controls the watchlist, grid, and expanded charts',async({page})=>{
  await page.setViewportSize({width:1800,height:1000});
  let settings={version:1,effectiveAt:at,value:{...profile,screenerChartDepth:250,watchlistChartDepth:180}};
  let socket:WebSocketRoute|undefined;
  let generation=0;
  const requestedDepths:number[]=[];
  await page.routeWebSocket('**/ws',ws=>{
    socket=ws;
    ws.onMessage(raw=>{
      const message=JSON.parse(String(raw));
      if(message.type==='chart.subscribe'&&message.ids.includes(id)) {
        generation=message.generation;
        ws.send(JSON.stringify({type:'chart.snapshot',generation,chart:{...chart,bars:bars('3m',200)}}));
      }
    });
  });
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname) {
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings,sources:{},signals:[],
        workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}}}});
      case '/api/watchlist':return route.fulfill({json:[
        {id,exchange:'binance',symbol:'BTCUSDT',turnover24h:'10000000',trades24h:1000,priceChange24h:3,natr5m:1.2,volatility24h:4},
        {id:'binance:usdt-perp:ETHUSDT',exchange:'binance',symbol:'ETHUSDT',
          turnover24h:'9000000',trades24h:1900,priceChange24h:2,natr5m:1.1,volatility24h:3},
      ]});
      case '/api/chart': {
        if(!url.searchParams.has('before')&&Number(url.searchParams.get('limit'))>3)requestedDepths.push(Number(url.searchParams.get('limit')));
        const frame=url.searchParams.get('frame') as ChartFrame;
        const days=Number(url.searchParams.get('days')??30);
        const limit=Math.min(Number(url.searchParams.get('limit')),Math.floor(days*86_400_000/frameMs(frame)));
        return route.fulfill({json:{...chart,bars:bars(frame,limit),history:{nextBefore:null,asOf:at}}});
      }
      case '/api/settings':
        settings={version:settings.version+1,effectiveAt:at,value:route.request().postDataJSON().value};
        return route.fulfill({json:settings});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  const watch=page.getByRole('region',{name:'Список наблюдения'});
  const single=page.getByRole('complementary',{name:'График инструмента'});
  const layoutSettings=watch.getByRole('button',{name:'Настройки списка наблюдения'});
  const plots=watch.locator('.watch-plot');
  const timeframe=(slot:number)=>watch.getByRole('button',{name:new RegExp('^Таймфрейм графика '+slot+' ·')});
  const frameOptions=(slot:number)=>watch.getByRole('group',{name:'Таймфрейм графика '+slot,exact:true});
  async function pickCount(label:string) {
    await layoutSettings.click();
    const options=watch.locator('.watch-layout-settings');
    if(!await options.evaluate(el=>el.hasAttribute('open')))await options.locator('summary').click();
    await options.getByRole('button',{name:label,exact:true}).click();
    await watch.getByRole('button',{name:'Закрыть настройки списка'}).click();
  }
  async function pickFrame(slot:number,label:string) {
    await timeframe(slot).click();
    await frameOptions(slot).getByRole('button',{name:label,exact:true}).click();
    await expect(frameOptions(slot)).toBeHidden();
  }
  async function checkWatchlist(expected:number) {
    await nav.getByRole('button',{name:'Список наблюдения',exact:true}).click();
    await expect(plots).toHaveCount(4);
    for(const frame of frames)
      await expect.poll(()=>candleCount(watch.getByRole('region',{name:frame,exact:true}))).toBe(expected);
    await watch.getByRole('button',{name:'Развернуть 1 час'}).click();
    await expect(single.getByRole('button',{name:/^(Ранее|Начало доступной истории|К текущей свече)$/})).toHaveCount(0);
    await expect.poll(()=>candleCount(single)).toBe(expected);
  }
  await checkWatchlist(250);
  await expect(watch.getByRole('columnheader',{name:/NATR/})).toHaveAttribute('aria-sort','descending');
  await expect(watch.locator('tbody tr').first()).toContainText('BTC');
  for(const tool of ['Горизонтальный луч','Трендовая линия','Прямоугольник']){
    const first=watch.locator('.watch-plot').first();
    await first.getByRole('button',{name:tool,exact:true}).click();
    await expect(watch.locator('.drawing-price,.drawing-hint:not(.error)')).toHaveCount(0);
    await first.getByRole('button',{name:tool,exact:true}).click();
  }

  const singleFrames=single.getByRole('group',{name:'Таймфрейм раскрытого графика'});
  await singleFrames.getByRole('button',{name:'Сутки',exact:true}).click();
  await expect.poll(()=>candleCount(single)).toBe(250);
  await singleFrames.getByRole('button',{name:'1 час',exact:true}).click();
  await expect.poll(()=>candleCount(single)).toBe(250);

  const area=(await plot(single).boundingBox())!;
  await page.mouse.move(area.x+area.width*.6,area.y+area.height*.5);
  await page.mouse.wheel(0,-500);
  await expect.poll(()=>candleCount(single)).toBeLessThan(245);
  await expect(single.locator('[data-zooming]')).toHaveCount(0);
  const zoomed=await candleCount(single);
  const pixels=()=>plot(single).evaluate(el=>(el as HTMLCanvasElement).toDataURL());
  const initial=await pixels();
  socket!.send(JSON.stringify({type:'chart.patch',generation,instrumentId:id,
    bar:{...bars('3m',1)[0],close:'108',revision:1,lastTradeAt:at+10}}));
  await expect.poll(async()=>await pixels()!==initial).toBe(true);
  expect(await candleCount(single)).toBe(zoomed);
  await single.getByRole('button',{name:'Закрыть',exact:true}).click();

  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const sections=page.getByRole('navigation',{name:'Разделы настроек'});
  await sections.getByRole('button',{name:'Графики',exact:true}).click();
  await expect(sections.getByRole('button',{name:'Список наблюдения',exact:true})).toHaveCount(0);
  await expect(page.getByRole('dialog',{name:'Настройки'}).getByRole('spinbutton')).toHaveCount(3);
  await expect(page.getByRole('spinbutton',{name:'Формации 2×2'})).toHaveValue('');
  await expect(page.getByRole('spinbutton',{name:'Формации 3×3'})).toHaveValue('');
  const depth=page.getByRole('spinbutton',{name:'На всех графиках'});
  await expect(depth).toHaveValue('250');
  requestedDepths.length=0;
  await depth.fill('120');
  await page.getByRole('button',{name:'Сохранить настройки',exact:true}).click();
  await expect(page.locator('.settings-actions').getByRole('status')).toContainText('Сохранена версия 2');
  expect(settings.value).toMatchObject({watchlistChartDepth:120,screenerChartDepth:120,chartDepth:200});
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  await checkWatchlist(120);
  expect(new Set(requestedDepths)).toEqual(new Set([120]));
  await single.getByRole('button',{name:'Закрыть',exact:true}).click();
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  const market=page.getByTestId('market-grid-card').filter({hasText:'BTCUSDT'}).first();
  await expect.poll(()=>candleCount(market)).toBe(120);
  await market.getByRole('button',{name:'Расширенный график',exact:true}).click();
  const expanded=page.getByRole('dialog',{name:'Расширенный график инструмента'});
  for(const frame of frames)
    await expect.poll(()=>candleCount(expanded.getByRole('region',{name:frame,exact:true}))).toBe(120);
  await expanded.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.reload();
  await checkWatchlist(120);
  await single.getByRole('button',{name:'Закрыть',exact:true}).click();
  await timeframe(1).focus();
  await timeframe(1).press('Enter');
  await expect(frameOptions(1).getByRole('button')).toHaveText(['1м','3м','5м','15м','1 час','4 часа','Сутки']);
  await expect(frameOptions(1).getByRole('button',{name:'1м',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('Escape');
  await expect(frameOptions(1)).toBeHidden();
  await pickFrame(1,'5м');
  await pickFrame(4,'4 часа');
  await expect(timeframe(2)).toHaveText('5м');
  await expect.poll(()=>candleCount(plots.nth(1))).toBe(120);
  await pickCount('Один график');
  await expect(plots).toHaveCount(1);
  await expect(watch.locator('.watch-heading').getByRole('group',{name:'Показатели монеты'})).toBeVisible();
  await expect(plots.first().getByRole('group',{name:'Показатели монеты'})).toHaveCount(0);
  await watch.locator('tbody tr').filter({hasText:'ETH'}).locator('td').nth(2).click();
  await expect(watch.getByRole('heading',{name:'ETHUSDT'})).toBeVisible();
  await expect(timeframe(1)).toHaveText('5м');
  await watch.getByRole('button',{name:'Развернуть 5м'}).click();
  await expect(singleFrames.getByRole('button',{name:'5м',exact:true})).toHaveAttribute('aria-pressed','true');
  await single.getByRole('button',{name:'Закрыть',exact:true}).click();
  await pickCount('Два рядом');
  await expect(plots).toHaveCount(2);
  await pickCount('Один сверху и два снизу');
  await expect(plots).toHaveCount(3);
  await page.reload();
  await nav.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  await expect(plots).toHaveCount(3);
  await expect(timeframe(1)).toHaveText('5м');
  await pickCount('Четыре поровну');
  await expect(plots).toHaveCount(4);
  await expect(timeframe(4)).toHaveText('4 часа');
});

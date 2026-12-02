import {expect,test} from '@playwright/test';
import type {Locator,WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

const id='binance:usdt-perp:BTCUSDT';
const at=Date.UTC(2026,10,26,12,1,10);
const chart={instrumentId:id,signals:[],oi:[],liq:[],status:'Наблюдение'};
const frames=['1м','5м','15м','4 часа'];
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

test('watchlist plots and the single chart use their own saved candle depth',async({page})=>{
  await page.setViewportSize({width:1800,height:1000});
  const {watchlistChartDepth:_depth,...legacy}=profile;
  let settings={version:1,effectiveAt:at,value:{...legacy,screenerChartDepth:180}};
  let socket:WebSocketRoute|undefined;
  let generation=0;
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
      case '/api/watchlist':return route.fulfill({json:[{id,exchange:'binance',symbol:'BTCUSDT',
        turnover24h:'10000000',trades24h:1000,priceChange24h:3,natr5m:1.2,volatility24h:4}]});
      case '/api/chart': {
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
  async function checkWatchlist(expected:number) {
    await nav.getByRole('button',{name:'Список наблюдения',exact:true}).click();
    for(const frame of frames)
      await expect.poll(()=>candleCount(watch.getByRole('region',{name:frame,exact:true}))).toBe(expected);
    await watch.getByRole('button',{name:'Развернуть 4 часа'}).click();
    await expect.poll(()=>candleCount(single)).toBe(expected);
  }
  await checkWatchlist(250);

  const singleFrames=single.getByRole('group',{name:'Таймфрейм раскрытого графика'});
  await singleFrames.getByRole('button',{name:'Сутки',exact:true}).click();
  await expect.poll(()=>candleCount(single)).toBe(250);
  await singleFrames.getByRole('button',{name:'4 часа',exact:true}).click();
  await expect.poll(()=>candleCount(single)).toBe(250);

  const area=(await plot(single).boundingBox())!;
  await page.mouse.move(area.x+area.width*.6,area.y+area.height*.5);
  await page.mouse.wheel(0,-500);
  await expect.poll(()=>candleCount(single)).toBeLessThan(245);
  const zoomed=await candleCount(single);
  const pixels=()=>plot(single).evaluate(el=>(el as HTMLCanvasElement).toDataURL());
  const initial=await pixels();
  socket!.send(JSON.stringify({type:'chart.patch',generation,instrumentId:id,
    bar:{...bars('3m',1)[0],close:'108',revision:1,lastTradeAt:at+10}}));
  await expect.poll(async()=>await pixels()!==initial).toBe(true);
  expect(await candleCount(single)).toBe(zoomed);
  await single.getByRole('button',{name:'Закрыть',exact:true}).click();

  await nav.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('navigation',{name:'Разделы настроек'}).getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const depth=page.getByRole('spinbutton',{name:'Свечей при открытии графика'});
  await expect(depth).toHaveValue('250');
  await depth.fill('120');
  await page.getByRole('button',{name:'Сохранить настройки',exact:true}).click();
  await expect(page.locator('.settings-actions').getByRole('status')).toContainText('Сохранена версия 2');
  expect(settings.value).toMatchObject({watchlistChartDepth:120,screenerChartDepth:180,chartDepth:200});
  await checkWatchlist(120);
  await page.reload();
  await checkWatchlist(120);
});

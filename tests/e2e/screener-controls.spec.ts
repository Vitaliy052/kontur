import {expect,test} from '@playwright/test';
import type {Locator,WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {chartFrames,frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../packages/contracts/src/time.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';
import {frameLabels} from '../../apps/web/src/features/chart/Timeframes.tsx';
import {recentChartDepth} from '../../apps/web/src/features/chart/recent-chart.ts';

const id='binance:usdt-perp:BTCUSDT';
const at=Date.UTC(2026,10,26,12,1,10);
const bar=(openAt:number,price='100',final=false):Bar=>({openAt,open:'100',high:price,low:'100',close:price,
  turnover:'2000',final,quality:'complete',revision:0});
const candles=(frame:ChartFrame,end=at)=>Array.from({length:80},(_,i)=>
  bar(frameBucket(end,frame)-(79-i)*frameMs(frame),i%2?'101':'103',i<79));
const signal:Signal={instrumentId:id,ruleId:'volume',id:'volume-2',seq:2,marketAt:at-600_000,
  receivedAt:at,createdAt:at,episodeKey:'volume',settingsVersion:1,count24h:4,previousAt:null,evidence:{multiple:'4',turnover:'50000'}};
const alternative:Signal={...signal,id:'rise-1',seq:1,ruleId:'price_fast',evidence:{percent:'3'}};
const surface=(parent:Locator)=>parent.locator('.chart-surface canvas').first();
const pixels=(parent:Locator)=>surface(parent).evaluate(c=>(c as HTMLCanvasElement).toDataURL());

test('native timeframe candles render live, screener rules stay local, and cards show market metrics',async({page})=>{
  await page.setViewportSize({width:1080,height:950});
  const errors:string[]=[];
  let allowInitialHistory!:()=>void;
  const initialHistory=new Promise<void>(resolve=>{allowInitialHistory=resolve;});
  let releaseExpanded:(()=>void)|undefined;
  let expandedHistory:Promise<void>|undefined;
  const warmed=new Set<ChartFrame>();
  let releaseEarlier:(()=>void)|undefined;
  let earlierHistory:Promise<void>|undefined;
  function holdEarlier() {earlierHistory=new Promise<void>(resolve=>{releaseEarlier=resolve;});}
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    const chart={instrumentId:id,bars:[],signals:[signal,alternative],oi:[],liq:[],status:'Наблюдение'};
    switch(url.pathname) {
      case '/api/session': return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap': return route.fulfill({json:{cursor:2,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},sources:{},
        signals:[signal],signalAlternatives:[alternative]}});
      case '/api/instrument-metrics': return route.fulfill({json:{turnover24h:'5320000',priceChange24h:-2.5,natr5m:1.14,
        correlationBtc:0.72,funding:{rate:-0.000207,nextAt:Date.now()+7_200_000}}});
      case '/api/watchlist': return route.fulfill({json:[
        {id,exchange:'binance',symbol:'BTCUSDT',trades24h:20000,priceChange24h:3,volatility24h:6,natr5m:1.4},
        {id:'binance:usdt-perp:ETHUSDT',exchange:'binance',symbol:'ETHUSDT',trades24h:10000,priceChange24h:-2,volatility24h:5,natr5m:.8},
      ]});
      case '/api/chart-oi': return route.fulfill({json:[]});
      case '/api/chart': {
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        const before=Number(url.searchParams.get('before'));
        const end=before||Number(url.searchParams.get('at'))||at;
        if(frame==='3m'&&end===at) await initialHistory;
        const limit=Number(url.searchParams.get('limit'));
        const inspectorArchive=limit===recentChartDepth&&url.searchParams.get('panels')!=='0'&&!before;
        if(frame==='1m'&&inspectorArchive&&expandedHistory) await expandedHistory;
        if(frame==='1m'&&before&&earlierHistory) await earlierHistory;
        const bars=candles(frame,end);
        const nextBefore=frame==='1m'&&!before&&limit>3&&url.searchParams.get('panels')!=='0'?bars[0].openAt:null;
        await route.fulfill({json:{...chart,bars:limit===3?bars.slice(-3):end===at?bars:bars.slice(0,-1),history:{nextBefore,asOf:at}}});
        if(inspectorArchive) warmed.add(frame);
        return;
      }
      case '/api/drawings': return route.fulfill({json:[{id:'level-reference',version:1,value:{
        kind:'ray',from:{time:at-180000,price:'101.5'},color:'indigo',
      }}]});
      case '/api/signals': return route.fulfill({json:{signals:[signal,alternative],cursor:null}});
      case '/api/signals/'+signal.id:
      case '/api/signals/'+alternative.id: return route.fulfill({json:{context:[],panels:{oi:[],liq:[]},episode:null}});
      default: return route.fulfill({json:[]});
    }
  });
  let socket:WebSocketRoute|undefined;
  let generation=0,revision=0;
  await page.routeWebSocket('**/ws',ws=>{
    socket=ws;
    ws.onMessage(raw=>{
      const message=JSON.parse(String(raw));
      if(message.type==='chart.subscribe'&&message.ids.includes(id)) {
        generation=message.generation;
        ws.send(JSON.stringify({type:'chart.snapshot',generation,chart:{
          instrumentId:id,bars:candles('3m').slice(-2),signals:[signal,alternative],oi:[],liq:[],status:'Наблюдение',
        }}));
      }
    });
  });
  await page.goto('/');
  const card=page.getByTestId('signal-card');
  const filter=page.getByRole('group',{name:'Сигналы скринера'});
  const volume=filter.getByRole('button',{name:'Всплеск объёма'});
  const main=page.getByRole('group',{name:'Таймфрейм скринера'});
  const inspector=page.getByRole('complementary',{name:'График инструмента'});
  const inspectorFrames=inspector.getByRole('group',{name:'Таймфрейм раскрытого графика'});
  const plot=inspector.locator('.chart-surface tr > td:nth-child(2) > div > canvas:first-child').first();
  async function rayX() {
    return plot.evaluate(element=>{
      const canvas=element as HTMLCanvasElement;
      const {width,height}=canvas,data=canvas.getContext('2d')!.getImageData(0,0,width,height).data;
      let x=width;
      for(let i=0;i<data.length;i+=4) if(data[i]===121&&data[i+1]===117&&data[i+2]===255) x=Math.min(x,i/4%width);
      return x===width?-1:x*canvas.getBoundingClientRect().width/width;
    });
  }
  async function keepsPosition(anchor:()=>Promise<number>) {
    const original=await anchor();
    const area=(await plot.boundingBox())!;
    const x=area.x+area.width*.68,y=area.y+area.height*.45;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x-area.width*.22,y,{steps:12});
    await page.mouse.up();
    await expect.poll(async()=>original-await anchor()).toBeGreaterThan(area.width*.12);
    const shifted=await anchor();
    expect(shifted).toBeGreaterThan(0);
    const earlier=inspector.getByRole('button',{name:'Ранее',exact:true});
    if(await earlier.isVisible()) await earlier.click();
    releaseEarlier?.();
    await expect(inspector.getByRole('button',{name:'Начало доступной истории'})).toBeVisible();
    await plot.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    expect(Math.abs(await anchor()-shifted)).toBeLessThan(2);
  }
  async function moves(parent:Locator) {
    await expect(surface(parent)).toBeVisible();
    await expect.poll(()=>generation).toBeGreaterThan(0);
    // A fixed archive response ensures any movement comes from the WebSocket patch.
    await surface(parent).evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const before=await pixels(parent);
    const price=String(110+revision);
    socket!.send(JSON.stringify({type:'chart.patch',generation,instrumentId:id,
      bar:{...bar(frameBucket(at,'3m'),price),lastTradeAt:at+1+revision,revision:++revision}}));
    await expect.poll(async()=>await pixels(parent)!==before,{timeout:2000}).toBe(true);
  }
  await expect.poll(()=>generation).toBeGreaterThan(0);
  await expect(card.getByText('Загружаю свечи…')).toBeVisible();
  await expect(surface(card)).toHaveCount(0);
  allowInitialHistory();
  await expect(surface(card)).toBeVisible();
  const footer=card.locator('footer');
  await expect(footer.getByTitle(/Оборот за 24 ч/)).toHaveText('5.32M');
  await expect(footer.getByTitle(/NATR 5м/)).toHaveText('1,14%');
  await expect(footer.getByTitle(/Изменение цены за 24 ч/)).toHaveText(/2,5%/);
  await expect(footer.getByTitle(/Ставка фандинга/)).toHaveText(/0,0207%/);
  await expect(footer.getByTitle(/До следующего фандинга/)).toHaveText(/\d{2}:\d{2}/);
  await expect(footer.getByTitle(/Корреляция с BTCUSDT/)).toHaveText('0,72');
  expect(await footer.locator(':scope > span').evaluateAll(items=>{
    const centers=items.map(el=>{const box=el.getBoundingClientRect();return box.top+box.height/2;});
    return Math.max(...centers)-Math.min(...centers);
  })).toBeLessThan(1);
  expect(await footer.evaluate(el=>el.scrollWidth)).toBe(await footer.evaluate(el=>el.clientWidth));
  for(const frame of chartFrames) {
    await main.getByRole('button',{name:frameLabels[frame],exact:true}).click();
    await moves(card);
  }
  await card.getByRole('button',{name:'Развернуть график BTCUSDT'}).click();
  expandedHistory=new Promise<void>(resolve=>{releaseExpanded=resolve;});
  holdEarlier();
  await inspectorFrames.getByRole('button',{name:'1м',exact:true}).click();
  await expect(inspector.getByText('Загружаю свечи…')).toBeVisible();
  await expect(surface(inspector)).toHaveCount(0);
  releaseExpanded?.();
  await moves(inspector);
  await expect.poll(rayX).toBeGreaterThan(0);
  await keepsPosition(rayX);
  await expect.poll(()=>warmed.has('5m')&&warmed.has('15m')).toBe(true);
  await page.route('**/api/chart?**',route=>{
    const url=new URL(route.request().url());
    return url.searchParams.get('frame')==='5m'&&url.searchParams.get('limit')===String(recentChartDepth)
      ?route.fulfill({status:503,json:{error:'Offline'}}):route.fallback();
  });
  await inspectorFrames.getByRole('button',{name:'5м',exact:true}).click();
  await expect(surface(inspector)).toBeVisible();
  await page.unroute('**/api/chart?**');
  await inspector.getByRole('button',{name:'Закрыть',exact:true}).click();

  await volume.click();
  await expect(volume).toHaveAttribute('aria-pressed','false');
  await expect(card.locator('.evidence')).toContainText('Быстрый рост');
  await page.reload();
  await expect(volume).toHaveAttribute('aria-pressed','false');
  await expect(card.locator('.evidence')).toContainText('Быстрый рост');
  await page.getByRole('button',{name:'Журнал',exact:true}).click();
  await page.locator('.history-row').filter({hasText:'Всплеск объёма'}).click();
  await expect(inspector.getByRole('button',{name:'Сейчас',exact:true})).toHaveAttribute('aria-pressed','true');
  await moves(inspector);
  await inspectorFrames.getByRole('button',{name:'1м',exact:true}).click();
  await expect(surface(inspector)).toBeVisible();
  holdEarlier();
  await inspector.getByRole('button',{name:'На момент события'}).click();
  const guide=inspector.locator('.chart-event-guide');
  await expect(guide).toBeVisible();
  await keepsPosition(async()=>Number.parseFloat(await guide.evaluate(el=>(el as HTMLElement).style.left)));
  await page.getByRole('navigation',{name:'Разделы'}).getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const watch=page.getByRole('region',{name:'Список наблюдения'});
  await expect(watch.getByRole('heading',{name:'BTCUSDT'})).toBeVisible();
  const plots=watch.locator('.watch-plot');
  await expect(plots).toHaveCount(4);
  for(const frame of ['1m','5m','15m','4h'] as const) {
    const tile=watch.getByRole('region',{name:frameLabels[frame],exact:true});
    await expect(surface(tile)).toBeVisible();
  }
  const minutePlot=watch.getByRole('region',{name:'1м',exact:true});
  const fiveMinutePlot=watch.getByRole('region',{name:'5м',exact:true});
  const paneRows=(tile:Locator)=>tile.locator('.chart-surface table tr');
  async function oiShare(tile:Locator) {
    const rows=paneRows(tile);
    const price=(await rows.nth(0).boundingBox())!.height;
    const interest=(await rows.nth(2).boundingBox())!.height;
    return interest/(price+interest);
  }
  const originalShare=await oiShare(minutePlot);
  expect(originalShare).toBeCloseTo(1.2/5.8,2);
  const divider=(await paneRows(minutePlot).nth(1).boundingBox())!;
  const dividerX=divider.x+divider.width/2,dividerY=divider.y+divider.height/2;
  await page.mouse.move(dividerX,dividerY);
  await page.mouse.down();
  await page.mouse.move(dividerX,dividerY-25,{steps:6});
  await expect.poll(()=>oiShare(fiveMinutePlot)).toBeGreaterThan(originalShare+.04);
  await page.mouse.up();
  expect(await oiShare(fiveMinutePlot)).toBeCloseTo(await oiShare(minutePlot),2);
  const oiImages=()=>minutePlot.locator('.chart-surface canvas').evaluateAll(canvases=>canvases.map(canvas=>
    (canvas as HTMLCanvasElement).toDataURL()).join());
  const beforeOi=await oiImages();
  socket!.send(JSON.stringify({type:'chart.panels',generation,instrumentId:id,
    oi:{time:at,base:'28500000',mark:null,markAt:null}}));
  await expect.poll(async()=>await oiImages()!==beforeOi).toBe(true);
  await watch.getByRole('button',{name:'Отметить флажком ETHUSDT'}).click();
  await watch.getByRole('button',{name:'Сначала отмеченные монеты'}).click();
  await expect(watch.locator('tbody tr').first()).toContainText('ETHUSDT');
  await watch.getByRole('button',{name:'Избранное',exact:true}).click();
  await expect(watch.getByRole('button',{name:'BTCUSDT',exact:true})).toHaveCount(0);
  await watch.getByRole('button',{name:'Избранное',exact:true}).click();
  await watch.getByRole('button',{name:'Сделки',exact:false}).click();
  await expect(watch.locator('tbody tr').first()).toContainText('BTCUSDT');
  await watch.getByText('Фильтры по показателям').click();
  await watch.getByLabel('NATR от, %').fill('1');
  await expect(watch.getByRole('button',{name:'ETHUSDT',exact:true})).toHaveCount(0);
  await watch.getByLabel('NATR от, %').clear();
  await watch.getByLabel('Поиск монеты').fill('ETH');
  await watch.getByRole('button',{name:'ETHUSDT',exact:true}).click();
  await expect(watch.getByRole('heading',{name:'ETHUSDT'})).toBeVisible();
  await watch.getByRole('button',{name:'Развернуть 4 часа'}).click();
  await expect(inspectorFrames.getByRole('button',{name:'4 часа',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(surface(inspector)).toBeVisible();
  expect(await oiShare(inspector)).toBeCloseTo(await oiShare(fiveMinutePlot),2);
  expect(errors).toEqual([]);
});

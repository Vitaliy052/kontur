import {expect,test} from '@playwright/test';
import type {Locator,WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {chartFrames,frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../packages/contracts/src/time.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';
import type {Workspace} from '../../packages/contracts/src/settings.ts';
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
const hasYellowMarkers=(tile:Locator)=>tile.locator('.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child')
  .evaluate(el=>{
    const canvas=el as HTMLCanvasElement;
    const {data}=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height);
    for(let i=0;i<data.length;i+=4) if(data[i]===255&&data[i+1]===210&&data[i+2]===129) return true;
    return false;
  });

test('a live signal requests the configured depth before the WebSocket snapshot arrives',async({page})=>{
  const savedDepth=275;
  const now=Date.now();
  let feed:WebSocketRoute|undefined;
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    if(JSON.parse(String(raw)).type==='feed.subscribe') {
      feed=socket;
      socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
    }
  }));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/api/session')return route.fulfill({json:{csrf:'test'}});
    if(url.pathname==='/api/bootstrap')return route.fulfill({json:{cursor:0,signals:[],
      settings:{version:1,effectiveAt:now,value:{...profile,screenerChartDepth:savedDepth}},
      sources:{binance:{state:'live',at:now,active:1,ready:1,selected:1}},
      workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}}}});
    if(url.pathname==='/api/chart')return route.fulfill({json:{instrumentId:id,signals:[],oi:[],liq:[],status:'Наблюдение',
      history:{nextBefore:null,asOf:now},bars:Array.from({length:Number(url.searchParams.get('limit'))},(_,i)=>
        ({...bar(frameBucket(now,'3m')-(savedDepth-1-i)*frameMs('3m'),'103',i<savedDepth-1),high:'110'}))}});
    return route.fulfill({json:[]});
  });
  await page.goto('/');
  await expect.poll(()=>Boolean(feed)).toBe(true);
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/chart',{timeout:4000});
  feed!.send(JSON.stringify({type:'signal.created',signal:{...signal,marketAt:now,createdAt:now,receivedAt:now}}));
  const card=page.getByTestId('signal-card');
  await expect(card).toBeVisible();
  expect(new URL((await response).url()).searchParams.get('limit')).toBe(String(savedDepth));
  await expect(surface(card)).toBeVisible();
});

test('signal cards show 250 candles on an older profile and use the saved depth on new cards',async({page})=>{
  await page.setViewportSize({width:1600,height:900});
  const {screenerChartDepth:_cardDepth,watchlistChartDepth:_watchlistDepth,...legacy}=profile;
  let settings={version:1,effectiveAt:at,value:legacy};
  let workspace:{version:number;value:Workspace}={version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}};
  const latest=frameBucket(at,'3m');
  const bars=Array.from({length:330},(_,i)=>({...bar(latest-(329-i)*frameMs('3m'),'103',i<329),high:'110'}));
  const chart={instrumentId:id,bars:bars.slice(-200),signals:[signal],oi:[],liq:[],status:'Наблюдение'};
  let socket:WebSocketRoute|undefined;
  let generation=0;
  await page.routeWebSocket('**/ws',ws=>{
    socket=ws;
    ws.onMessage(raw=>{
      const message=JSON.parse(String(raw));
      if(message.type==='chart.subscribe'&&message.ids.includes(id)) {
        generation=message.generation;
        ws.send(JSON.stringify({type:'chart.snapshot',generation,chart}));
      }
    });
  });
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname) {
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:2,settings,sources:{binance:{state:'live',selected:208}},signals:[signal],workspace}});
      case '/api/workspace': {
        const {expectedVersion,value}=route.request().postDataJSON();
        expect(expectedVersion).toBe(workspace.version);
        workspace={version:workspace.version+1,value};
        return route.fulfill({json:workspace});
      }
      case '/api/settings': {
        const save=route.request().postDataJSON();
        settings={version:settings.version+1,effectiveAt:at,value:save.value};
        return route.fulfill({json:settings});
      }
      case '/api/chart': {
        const limit=Number(url.searchParams.get('limit'));
        const before=Number(url.searchParams.get('before'))||Infinity;
        const history=bars.filter(bar=>bar.openAt<before).slice(-limit);
        return route.fulfill({json:{...chart,bars:history,history:{nextBefore:history[0]?.openAt??null,asOf:at}}});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  const card=page.getByTestId('signal-card');
  const plot=card.locator('.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child');
  await expect(page.getByRole('heading',{name:'Скринер',exact:true})).toHaveCount(0,{timeout:1000});
  await expect(page.getByText('Бессрочные контракты USDT')).toHaveCount(0);
  await expect(page.getByText(/208 в отборе/)).toHaveCount(0);
  await expect(page.getByRole('group',{name:'Сигналы скринера'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Все биржи',exact:true})).toHaveCount(0);
  await expect(page.getByRole('group',{name:'Таймфрейм скринера'})).toBeVisible();
  await expect(page.getByRole('button',{name:/Масштаб графиков/})).toBeVisible();
  await expect(page.getByRole('button',{name:'3×3'})).toHaveAttribute('aria-pressed','true');
  await expect.poll(async()=> (await card.locator('.chart').boundingBox())?.height).toBeGreaterThan(70);
  await expect(plot).toBeVisible();
  const nineChartHeight=(await card.locator('.chart').boundingBox())!.height;
  expect((await card.boundingBox())!.y).toBeLessThan(160);
  await page.getByRole('button',{name:'2×2'}).click();
  await expect.poll(async()=> (await card.locator('.chart').boundingBox())?.height).toBeGreaterThan(nineChartHeight);
  const visibleCandles=()=>plot.evaluate(el=>{
    const canvas=el as HTMLCanvasElement;
    const {width,height}=canvas;
    const pixels=canvas.getContext('2d')!.getImageData(0,0,width,height).data;
    // At the top of the equal-height wicks, each candle is one distinct stroke.
    for(let y=0;y<height;y++) {
      let runs=0,previous=false;
      for(let x=0;x<width;x++) {
        const i=(y*width+x)*4;
        const green=pixels[i]===65&&pixels[i+1]===213&&pixels[i+2]===167;
        if(green&&!previous) runs++;
        previous=green;
      }
      if(runs) return runs;
    }
    return 0;
  });
  await expect(plot).toBeVisible();
  await expect.poll(visibleCandles).toBe(250);
  await expect.poll(()=>hasYellowMarkers(card)).toBe(true);
  await page.keyboard.press('m');
  await expect.poll(()=>hasYellowMarkers(card),{timeout:2000}).toBe(false);
  await expect(card.locator('.evidence')).toContainText('Всплеск объёма');
  expect(await visibleCandles()).toBe(250);
  await page.keyboard.press('m');
  await expect.poll(()=>hasYellowMarkers(card)).toBe(true);

  const area=(await plot.boundingBox())!;
  await page.mouse.move(area.x+area.width*.6,area.y+area.height*.5);
  await page.mouse.wheel(0,-400);
  await expect.poll(visibleCandles).toBeLessThan(245);
  await expect(card.locator('[data-zooming]')).toHaveCount(0);
  const zoomed=await visibleCandles();
  const original=await pixels(card);
  socket!.send(JSON.stringify({type:'chart.patch',generation,instrumentId:id,
    bar:{...bar(latest,'106'),high:'110',lastTradeAt:at+1,revision:1}}));
  await expect.poll(async()=>await pixels(card)!==original).toBe(true);
  expect(await visibleCandles()).toBe(zoomed);

  const sections=page.getByRole('navigation',{name:'Разделы настроек'});
  const openSettings=()=>page.getByRole('button',{name:'Настройки',exact:true}).click();
  const closeSettings=()=>page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  await openSettings();
  const depth=page.getByRole('spinbutton',{name:'На всех графиках'});
  await expect(depth).toHaveCount(0);
  await sections.getByRole('button',{name:'Биржи',exact:true}).click();
  const exchanges=page.getByRole('group',{name:'Биржи скринера'});
  await exchanges.getByRole('button',{name:'Bybit',exact:true}).click();
  await expect(exchanges.getByRole('button',{name:'Bybit',exact:true})).toHaveAttribute('aria-pressed','true');
  expect(workspace.value.exchanges).toEqual(['bybit']);
  await closeSettings();
  await expect(card).toHaveCount(0);
  await openSettings();
  await sections.getByRole('button',{name:'Биржи',exact:true}).click();
  await exchanges.getByRole('button',{name:'Все биржи',exact:true}).click();
  await expect(exchanges.getByRole('button',{name:'Все биржи',exact:true})).toHaveAttribute('aria-pressed','true');
  await sections.getByRole('button',{name:'Графики',exact:true}).click();
  await expect(depth).toHaveValue('250');
  await depth.fill('120');
  await sections.getByRole('button',{name:'Горячие клавиши',exact:true}).click();
  await expect(depth).toHaveCount(0);
  const markerKey=page.getByRole('textbox',{name:'Метки сигналов в скринере'});
  await expect(markerKey).toHaveValue('M');
  await markerKey.press('KeyK');
  await expect(markerKey).toHaveValue('K');
  await sections.getByRole('button',{name:'Графики',exact:true}).click();
  await expect(depth).toHaveValue('120');
  await page.getByRole('button',{name:'Сохранить настройки',exact:true}).click();
  await expect(page.locator('.settings-actions').getByRole('status')).toContainText('Сохранена версия 2');
  expect(settings.value).toMatchObject({screenerChartDepth:120,watchlistChartDepth:120,chartDepth:200});
  await closeSettings();
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  await page.getByRole('button',{name:'Скринер',exact:true}).click();
  await expect.poll(visibleCandles).toBe(120);
  await expect.poll(()=>hasYellowMarkers(card)).toBe(true);
  await page.keyboard.press('m');
  await expect.poll(()=>hasYellowMarkers(card)).toBe(true);
  await page.keyboard.press('k');
  await expect.poll(()=>hasYellowMarkers(card)).toBe(false);
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  await page.keyboard.press('k');
  await page.getByRole('button',{name:'Скринер',exact:true}).click();
  await expect.poll(()=>hasYellowMarkers(card)).toBe(false);
  await page.reload();
  await expect.poll(visibleCandles).toBe(120);
  await expect.poll(()=>hasYellowMarkers(card)).toBe(false);
  await page.keyboard.press('k');
  await expect.poll(()=>hasYellowMarkers(card)).toBe(true);
});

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
  let earlierRequests=0,earlierResponses=0;
  function holdEarlier() {earlierHistory=new Promise<void>(resolve=>{releaseEarlier=resolve;});}
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    const requested=url.searchParams.get('instrumentId')??id;
    const chart={instrumentId:requested,bars:[],signals:requested===id?[signal,alternative]:[],oi:[],liq:[],status:'Наблюдение'};
    switch(url.pathname) {
      case '/api/session': return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap': return route.fulfill({json:{cursor:2,settings:{version:1,effectiveAt:at,value:{...profile,screenerChartDepth:recentChartDepth}},
        workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},sources:{},
        signals:[signal],signalAlternatives:[alternative]}});
      case '/api/instrument-metrics': return route.fulfill({json:{turnover24h:'5320000',priceChange24h:-2.5,natr5m:1.14,
        correlationBtc:0.72,funding:{rate:-0.000207,nextAt:Date.now()+7_200_000}}});
      case '/api/watchlist': return route.fulfill({json:[
        {id,exchange:'binance',symbol:'BTCUSDT',turnover24h:'5320000',trades24h:20000,priceChange24h:3,volatility24h:6,natr5m:1.4},
        {id:'binance:usdt-perp:ETHUSDT',exchange:'binance',symbol:'ETHUSDT',turnover24h:'4000000',trades24h:10000,priceChange24h:-2,volatility24h:5,natr5m:.8},
        ...Array.from({length:65},(_,i)=>({id:'binance:usdt-perp:FILL'+i+'USDT',exchange:'binance',symbol:'FILL'+i+'USDT',
          turnover24h:'1000',trades24h:100-i,priceChange24h:null,volatility24h:null,natr5m:null})),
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
        const earlier=frame==='1m'&&Boolean(before)&&Boolean(earlierHistory);
        if(earlier) {
          earlierRequests++;
          await earlierHistory;
        }
        const bars=candles(frame,end);
        const nextBefore=frame==='1m'&&!before&&limit>3&&url.searchParams.get('panels')!=='0'?bars[0].openAt:null;
        await route.fulfill({json:{...chart,bars:limit===3?bars.slice(-3):end===at?bars:bars.slice(0,-1),history:{nextBefore,asOf:at}}});
        if(earlier) earlierResponses++;
        if(inspectorArchive) warmed.add(frame);
        return;
      }
      case '/api/drawings': return route.fulfill({json:[{id:'level-reference',version:1,value:{
        kind:'ray',from:{time:at-180000,price:'101.5'},color:'indigo',
      }}]});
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
  const panes=inspector.locator('.chart-surface tr:not(:last-child) > td:nth-child(2) > div > canvas:first-child');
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
    const completed=earlierResponses;
    const original=await anchor();
    const area=(await plot.boundingBox())!;
    const x=area.x+area.width*.68,y=area.y+area.height*.45;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x-area.width*.22,y,{steps:12});
    await page.mouse.up();
    await expect.poll(async()=>original-await anchor()).toBeGreaterThan(area.width*.12);
    await page.mouse.wheel(0,100);
    await expect.poll(()=>earlierRequests).toBeGreaterThan(completed);
    const settled=()=>plot.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await settled();
    await expect(inspector.locator('[data-zooming]')).toHaveCount(0);
    const shifted=await anchor();
    expect(shifted).toBeGreaterThan(0);
    releaseEarlier?.();
    await expect.poll(()=>earlierResponses).toBeGreaterThan(completed);
    await settled();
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
  for(const value of ['5.32M','1,14%',/2,5%/,/0,0207%/,/\d{2}:\d{2}/,'0,72'])
    await expect(footer.getByText(value,{exact:true})).toBeVisible();
  const natr=footer.getByText('1,14%',{exact:true});
  await natr.hover();
  await expect(page.getByRole('tooltip')).toHaveText(/NATR 5м/,{timeout:500});
  await natr.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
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
  // Intervals are now loaded on demand. Establish a viewed 5m window before
  // checking that a temporary failure can reuse the browser's visible history.
  expect(warmed.has('15m')).toBe(false);
  await inspectorFrames.getByRole('button',{name:'5м',exact:true}).click();
  await expect(surface(inspector)).toBeVisible();
  await inspectorFrames.getByRole('button',{name:'1м',exact:true}).click();
  await expect(surface(inspector)).toBeVisible();
  await page.route('**/api/chart?**',route=>{
    const url=new URL(route.request().url());
    return url.searchParams.get('frame')==='5m'&&url.searchParams.get('limit')===String(recentChartDepth)
      ?route.fulfill({status:503,json:{error:'Offline'}}):route.fallback();
  });
  await inspectorFrames.getByRole('button',{name:'5м',exact:true}).click();
  await expect(surface(inspector)).toBeVisible();
  await expect(panes).toHaveCount(2);
  await page.unroute('**/api/chart?**');
  await inspector.getByRole('button',{name:'Закрыть',exact:true}).click();

  async function signalSettings(){
    await page.getByRole('button',{name:'Настройки',exact:true}).click();
    await page.getByRole('navigation',{name:'Разделы настроек'}).getByRole('button',{name:'Сигналы',exact:true}).click();
  }
  await signalSettings();
  await volume.click();
  await expect(volume).toHaveAttribute('aria-pressed','false');
  const settingsDialog=page.getByRole('dialog',{name:'Настройки'});
  const dismissSettings=()=>settingsDialog.getByRole('button',{name:'Закрыть',exact:true}).click();
  await dismissSettings();
  await expect(card.locator('.evidence')).toContainText('Быстрый рост');
  await page.reload();
  await signalSettings();
  await expect(volume).toHaveAttribute('aria-pressed','false');
  await dismissSettings();
  await expect(card.locator('.evidence')).toContainText('Быстрый рост');
  await signalSettings();
  await volume.click();
  await dismissSettings();
  await card.getByRole('button',{name:/Всплеск объёма/}).click();
  await expect(inspector.getByRole('button',{name:'На момент события',exact:true})).toHaveAttribute('aria-pressed','true');
  await inspector.getByRole('button',{name:'Сейчас',exact:true}).click();
  await expect(inspector.getByRole('button',{name:'Сейчас',exact:true})).toHaveAttribute('aria-pressed','true');
  await moves(inspector);
  await inspectorFrames.getByRole('button',{name:'1м',exact:true}).click();
  await expect(surface(inspector)).toBeVisible();
  holdEarlier();
  await inspector.getByRole('button',{name:'На момент события'}).click();
  const guide=inspector.locator('.chart-event-guide');
  await expect(guide).toBeVisible();
  await expect(panes).toHaveCount(2);
  await keepsPosition(async()=>Number.parseFloat(await guide.evaluate(el=>(el as HTMLElement).style.left)));
  await page.getByRole('navigation',{name:'Разделы'}).getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const watch=page.getByRole('region',{name:'Список наблюдения'});
  await expect(watch.getByRole('heading',{name:'BTCUSDT'})).toBeVisible();
  const table=watch.getByRole('table');
  await expect(table.locator('tbody tr')).toHaveCount(60);
  await expect(table.getByRole('button',{name:'Копировать BTCUSDT',exact:true})).toBeVisible();
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await watch.getByRole('heading',{name:'BTCUSDT'}).getByRole('button').click();
  await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe('BTCUSDT');
  const plots=watch.locator('.watch-plot');
  await expect(plots).toHaveCount(4);
  for(const frame of ['1m','5m','15m','1h'] as const) {
    const tile=watch.getByRole('region',{name:frameLabels[frame],exact:true});
    await expect(surface(tile)).toBeVisible();
  }
  const minutePlot=watch.getByRole('region',{name:'1м',exact:true});
  const metrics=watch.locator('.watch-heading').getByRole('group',{name:'Показатели монеты'});
  await expect(metrics.locator(':scope > span')).toHaveCount(6);
  await expect(metrics.getByText('5.32M')).toBeVisible();
  expect(await hasYellowMarkers(minutePlot)).toBe(false);
  await expect(metrics.getByText('Объём 24 ч',{exact:true})).toHaveCount(0);
  await metrics.getByText('5.32M').hover();
  await expect(page.getByRole('tooltip')).toHaveText(/Оборот за 24 ч/,{timeout:500});
  await expect(watch.getByRole('group',{name:'Показатели монеты'})).toHaveCount(1);
  const fiveMinutePlot=watch.getByRole('region',{name:'5м',exact:true});
  const minuteBox=(await minutePlot.locator('.chart').boundingBox())!;
  const fiveMinuteBox=(await fiveMinutePlot.locator('.chart').boundingBox())!;
  expect(minuteBox.y).toBeCloseTo(fiveMinuteBox.y,0);
  expect(minuteBox.height).toBeCloseTo(fiveMinuteBox.height,0);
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
  await expect(watch.locator('tbody tr').first()).toContainText('ETH');
  await watch.getByRole('button',{name:'Избранное',exact:true}).click();
  await expect(table.getByRole('button',{name:'BTC',exact:true})).toHaveCount(0);
  await watch.getByRole('button',{name:'Избранное',exact:true}).click();
  await watch.getByRole('button',{name:'Сделки',exact:false}).click();
  await expect(watch.locator('tbody tr').first()).toContainText('BTC');
  await watch.getByRole('button',{name:'Настройки списка наблюдения',exact:true}).click();
  await watch.getByLabel('Объём 24 ч от, USDT').fill('5000000');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.getByRole('button',{name:'Копировать BTCUSDT',exact:true})).toBeVisible();
  await watch.getByLabel('Объём 24 ч от, USDT').clear();
  await watch.getByLabel('NATR от, %').fill('1');
  await expect(table.getByRole('button',{name:'Копировать ETHUSDT',exact:true})).toHaveCount(0);
  await watch.getByLabel('NATR от, %').clear();
  await page.keyboard.press('Escape');
  await watch.getByLabel('Поиск монеты').fill('FILL64USDT');
  await expect(table.getByRole('button',{name:'Копировать FILL64USDT',exact:true})).toBeVisible();
  await watch.getByLabel('Поиск монеты').fill('ETH');
  await table.locator('tbody tr').filter({hasText:'ETH'}).locator('td').nth(2).click();
  await expect(watch.getByRole('heading',{name:'ETHUSDT'})).toBeVisible();
  await watch.getByRole('button',{name:'Развернуть 1 час'}).click();
  await expect(inspectorFrames.getByRole('button',{name:'1 час',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(surface(inspector)).toBeVisible();
  expect(await hasYellowMarkers(inspector)).toBe(false);
  expect(await oiShare(inspector)).toBeCloseTo(await oiShare(fiveMinutePlot),2);
  expect(errors).toEqual([]);
});

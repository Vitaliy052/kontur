import {expect,test} from '@playwright/test';
import type {Locator,WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {chartFrames,frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../packages/contracts/src/time.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';
import {frameLabels} from '../../apps/web/src/features/chart/Timeframes.tsx';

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
      case '/api/chart': {
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        const end=Number(url.searchParams.get('at'))||at;
        if(frame==='3m'&&end===at) await initialHistory;
        const limit=Number(url.searchParams.get('limit'));
        if(frame==='1m'&&limit===1440&&expandedHistory) await expandedHistory;
        const bars=candles(frame,end);
        return route.fulfill({json:{...chart,bars:limit===3?bars.slice(-3):end===at?bars:bars.slice(0,-1),history:{nextBefore:null,asOf:at}}});
      }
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
  await inspectorFrames.getByRole('button',{name:'1м',exact:true}).click();
  await expect(inspector.getByText('Загружаю свечи…')).toBeVisible();
  await expect(surface(inspector)).toHaveCount(0);
  releaseExpanded?.();
  await moves(inspector);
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
  expandedHistory=new Promise<void>(resolve=>{releaseExpanded=resolve;});
  await inspectorFrames.getByRole('button',{name:'1м',exact:true}).click();
  await expect(inspector.getByText('Загружаю свечи…')).toBeVisible();
  await expect(surface(inspector)).toHaveCount(0);
  releaseExpanded?.();
  await inspector.getByRole('button',{name:'На момент события'}).click();
  await expect(inspector.locator('.chart-event-guide')).toBeVisible();
  expect(errors).toEqual([]);
});

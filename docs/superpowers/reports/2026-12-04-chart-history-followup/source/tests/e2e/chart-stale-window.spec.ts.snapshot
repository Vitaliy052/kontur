import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Bar} from '../../packages/contracts/src/market.ts';
import type {ChartFrame} from '../../packages/contracts/src/time.ts';

for(const symbol of ['ZECUSDT','HYPEUSDT'])test(`${symbol}: delayed archive replaces stale history without changing the final visible window`,async({page})=>{
  const fixture=JSON.parse(readFileSync(`tests/fixtures/chart-history/${symbol}.json`,'utf8')) as {
    recordedAt:string;id:string;local:Bar[];frames:Record<ChartFrame,Bar[]>;
  };
  const at=Date.parse(fixture.recordedAt),id=fixture.id;
  await page.setViewportSize({width:1280,height:1000});
  await page.clock.install({time:at});
  await page.addInitScript(()=>localStorage.setItem('kontur.marketGrid.frame','3m'));
  let stale=false,release!:()=>void,barrier:Promise<void>,archiveDone=false,currentSeen=false,failedReplies=0;
  const chart=(bars:Bar[])=>({instrumentId:id,bars,signals:[],oi:[],liq:[],status:'История'});
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const sub=JSON.parse(String(raw));
    if(sub.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
    if(sub.type==='chart.subscribe')socket.send(JSON.stringify({type:'chart.snapshot',generation:sub.generation,chart:chart(stale?fixture.local:[])}));
  }));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url()),frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,signals:[],sources:{},settings:{version:1,effectiveAt:0,value:profile},workspace:{version:1,value:{pins:[],size:9,exchanges:['binance'],marketExchanges:['binance']}}}});
      case '/api/watchlist':return route.fulfill({json:[{id,exchange:'binance',symbol,priceChange24h:10,turnover24h:'20000000',trades24h:1000,volatility24h:20,natr5m:1}]});
      case '/api/chart-current':currentSeen=true;return route.fulfill({json:{bars:fixture.frames[frame].slice(-3),asOf:at}});
      case '/api/chart':{
        if(!url.searchParams.has('archive'))return route.fulfill({json:chart(stale?fixture.local:[])});
        await barrier;
        if(failedReplies>0){failedReplies--;return route.fulfill({json:{...chart([]),history:{nextBefore:null,unavailable:true}}});}
        const bars=fixture.frames[frame].filter(b=>b.final).slice(-Number(url.searchParams.get('limit'))+1);
        await route.fulfill({json:{...chart(bars),history:{nextBefore:bars[0]?.openAt,asOf:at}}});
        archiveDone=true;return;
      }
      default:return route.fulfill({json:[]});
    }
  });
  async function render(withStale:boolean,recover=false){
    stale=withStale;archiveDone=false;currentSeen=false;
    failedReplies=recover?1:0;
    barrier=new Promise<void>(resolve=>{release=resolve;});
    await page.goto('/');
    await page.getByRole('button',{name:'Сетка',exact:true}).click();
    await page.getByRole('group',{name:'Таймфрейм сетки'}).getByRole('button',{name:'3м',exact:true}).click();
    const card=page.getByTestId('market-grid-card');
    const canvas=card.locator('.chart-surface tr > td:nth-child(2) > div > canvas:first-child').first();
    await expect.poll(()=>currentSeen).toBe(true);
    await expect(canvas).toBeVisible();
    release();
    if(recover){
      await expect(card.getByText('История временно недоступна',{exact:true})).toBeVisible();
      await page.clock.runFor(8100);
    }
    await expect.poll(()=>archiveDone).toBe(true);
    await canvas.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await card.screenshot({path:`output/chart-history-repair-2/${symbol}-${recover?'recovered':withStale?'stale':'reference'}.png`});
    return createHash('sha256').update(await canvas.evaluate(el=>(el as HTMLCanvasElement).toDataURL())).digest('hex');
  }
  const reference=await render(false);
  const repaired=await render(true);
  expect(repaired).toBe(reference);
  expect(await render(true,true)).toBe(reference);
});

import {expect,test} from '@playwright/test';
import type {Locator,WebSocketRoute} from '@playwright/test';
import type {Bar,SourceState} from '../../packages/contracts/src/market.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';

const at=Date.UTC(2026,10,26,12,1,10);
const affected='binance:usdt-perp:BTCUSDT';
const healthy='binance:usdt-perp:ETHUSDT';
const openAt=frameBucket(at,'3m');
const bar=(time:number,price:string,final=false):Bar=>({openAt:time,open:'100',high:price,low:'100',close:price,
  turnover:'2000',final,quality:'complete',revision:0});
const bars=Array.from({length:64},(_,i)=>bar(openAt-(63-i)*frameMs('3m'),i%2?'105':'104',i<63));
const chart=(id:string,candles=bars)=>({instrumentId:id,bars:candles,signals:[],oi:[],liq:[],status:'Наблюдение'});
const source=(unavailableIds:string[]=[],updatedAt=at):SourceState=>({state:'live',at:updatedAt,selected:2,
  active:2-unavailableIds.length,ready:2-unavailableIds.length,unavailableIds});
const plot=(tile:Locator)=>tile.locator('.chart-surface tr > td:nth-child(2) > div > canvas:first-child').first();
const pixels=(tile:Locator)=>plot(tile).evaluate(async canvas=>{
  await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  return (canvas as HTMLCanvasElement).toDataURL();
});

test('only interrupted instruments use REST candles until a newer WebSocket trade arrives',async({page})=>{
  await page.setViewportSize({width:1200,height:900});
  const requests:string[]=[];
  const latest=new Map([affected,healthy].map(id=>[id,{...bars.at(-1)!,lastTradeAt:at}]));
  let generation=0;
  let socket:WebSocketRoute|undefined;
  let bootstrapSource=source();
  await page.routeWebSocket('**/ws',ws=>{
    socket=ws;
    ws.onMessage(raw=>{
      const message=JSON.parse(String(raw));
      if(message.type==='feed.subscribe')ws.send(JSON.stringify({type:'feed.ready',cursor:0}));
      if(message.type!=='chart.subscribe') return;
      generation=message.generation;
      for(const id of message.ids) ws.send(JSON.stringify({type:'chart.snapshot',generation,
        chart:chart(id,[...bars.slice(0,-1),latest.get(id)!])}));
    });
  });
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    const id=url.searchParams.get('instrumentId')??'';
    switch(url.pathname) {
      case '/api/session': return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap': return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins:[affected,healthy],size:4,exchanges:['binance','bybit']}},
        sources:{binance:bootstrapSource},signals:[]}});
      case '/api/chart': return route.fulfill({json:{...chart(id),history:{nextBefore:null,asOf:at}}});
      case '/api/chart-current': {
        requests.push(id);
        const minute=url.searchParams.get('frame')==='1m';
        return route.fulfill({json:{bars:minute?[bar(frameBucket(at,'1m'),'125')]:
          [...bars.slice(-3,-1),bar(openAt,'125')],asOf:at+10_000}});
      }
      default: return route.fulfill({json:[]});
    }
  });
  const publish=(status:SourceState)=>socket!.send(JSON.stringify({type:'source.status',exchange:'binance',status}));
  const trade=(id:string,price:string,lastTradeAt:number,revision:number)=>{
    const candle={...bar(openAt,price),lastTradeAt,revision};
    latest.set(id,candle);
    socket!.send(JSON.stringify({type:'chart.patch',generation,instrumentId:id,bar:candle}));
  };
  await page.goto('/');
  const impaired=page.getByTestId('signal-card').filter({hasText:'BTCUSDT'});
  const uninterrupted=page.getByTestId('signal-card').filter({hasText:'ETHUSDT'});
  await expect(plot(impaired)).toBeVisible();
  await expect(plot(uninterrupted)).toBeVisible();
  const beforeFallback=await pixels(impaired);
  const beforeHealthyTrade=await pixels(uninterrupted);
  publish(source([affected],at+1000));
  await expect.poll(async()=>await pixels(impaired)).not.toBe(beforeFallback);
  await expect(impaired.locator('.chart-feed-notice')).toHaveCount(0);
  expect(requests).toContain(affected);
  expect(requests).not.toContain(healthy);
  await expect(uninterrupted.getByText(/Последняя сделка/)).toHaveCount(0);

  trade(healthy,'115',at+1000,1);
  await expect.poll(async()=>await pixels(uninterrupted)).not.toBe(beforeHealthyTrade);

  const fallbackPixels=await pixels(impaired);
  trade(affected,'107',at+2000,1);
  expect(await pixels(impaired)).toBe(fallbackPixels);

  publish(source([],at+3000));
  expect(await pixels(impaired)).toBe(fallbackPixels);
  trade(affected,'135',at+20_000,2);
  await expect.poll(async()=>await pixels(impaired)).not.toBe(fallbackPixels);

  bootstrapSource=source([affected],at+30_000);
  await socket!.close({code:1011,reason:'test transport interruption'});
  await expect(page.getByText('Связь прервана')).toBeVisible();
  await expect.poll(()=>requests.includes(healthy)).toBe(true);
  await expect(page.getByText('В эфире')).toBeVisible();
  await expect(impaired.locator('.chart-feed-notice')).toHaveCount(0);
  await expect(uninterrupted.locator('.chart-feed-notice')).toHaveCount(0);
});

test('all watchlist timeframes share one live price for an instrument outside the screener feed',async({page})=>{
  const id='binance:usdt-perp:EVAAUSDT';
  const quotes=['125.437','132.487'];
  let quoteRequests=0;
  await page.addInitScript(prices=>{
    const fill=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(text,x,y,maxWidth){
      if(prices.includes(text))this.canvas.dataset.observedPrice=text;
      if(maxWidth===undefined)fill.call(this,text,x,y);
      else fill.call(this,text,x,y,maxWidth);
    };
  },quotes);
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const request=JSON.parse(String(raw));
    if(request.type==='chart.subscribe'&&request.ids.includes(id))
      socket.send(JSON.stringify({type:'chart.snapshot',generation:request.generation,chart:{...chart(id,[]),status:'История'}}));
  }));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins:[],size:4,exchanges:['binance']}},sources:{binance:source()},signals:[]}});
      case '/api/watchlist':return route.fulfill({json:[{id,exchange:'binance',symbol:'EVAAUSDT',turnover24h:'10000000',
        trades24h:1000,priceChange24h:3,natr5m:4.2,volatility24h:8}]});
      case '/api/chart': {
        const frame=url.searchParams.get('frame') as '1m'|'5m'|'15m'|'1h';
        const last=frameBucket(at,frame),step=frameMs(frame);
        const stale=Array.from({length:64},(_,i)=>bar(last-(63-i)*step,'104',i<63));
        // This fixture represents history observed before the live quote.
        // A later watermark would correctly protect its close from that quote.
        return route.fulfill({json:{...chart(id,stale),status:'История',history:{nextBefore:null,asOf:at-1000}}});
      }
      case '/api/chart-current': {
        expect(url.searchParams.get('frame')).toBe('1m');
        const index=Math.min(quoteRequests++,1);
        return route.fulfill({json:{bars:[bar(frameBucket(at,'1m'),quotes[index])],asOf:at+index*5000}});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByRole('navigation',{name:'Разделы',exact:true}).getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const plots=page.getByRole('region',{name:'Список наблюдения',exact:true}).locator('.watch-plot');
  await expect(plots).toHaveCount(4);
  for(const price of quotes){
    for(let i=0;i<4;i++)
      await expect(plots.nth(i).locator(`canvas[data-observed-price="${price}"]`).first()).toBeVisible({timeout:9_000});
  }
  expect(quoteRequests).toBe(2);
});

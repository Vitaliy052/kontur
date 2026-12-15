import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

test('four panels keep a newer native close until the shared quote catches up',async({page})=>{
  const at=Date.UTC(2026,11,10,12,1),id='binance:usdt-perp:NEWUSDT';
  await page.clock.install({time:at+55_000});
  await page.addInitScript(()=>{
    const fill=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(text,x,y,maxWidth){
      if(['109.437','101.437','111.437'].includes(text))this.canvas.dataset.observedPrice=text;
      if(maxWidth===undefined)fill.call(this,text,x,y);
      else fill.call(this,text,x,y,maxWidth);
    };
  });
  let quoteAt=at+10_000,price='101.437',quoteRequests=0;
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,signals:[],sources:{},
        settings:{version:1,effectiveAt:at,value:{...profile,chartDepth:120}},
        workspace:{version:1,value:{pins:[],size:4,exchanges:['binance']}}}});
      case '/api/watchlist':return route.fulfill({json:[{id,exchange:'binance',symbol:'NEWUSDT',
        turnover24h:'10000000',trades24h:1000,priceChange24h:3,natr5m:4.2,volatility24h:8}]});
      case '/api/chart':{
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        const end=frameBucket(at,frame),step=frameMs(frame),count=Number(url.searchParams.get('limit')??120);
        return route.fulfill({json:{instrumentId:id,status:'История',signals:[],oi:[],liq:[],tickSize:'0.001',
          bars:Array.from({length:count},(_,i)=>({openAt:end-(count-i-1)*step,open:'100',high:'110',low:'99',
            close:'109.437',turnover:'100',final:i<count-1,quality:'complete',revision:0})),
          history:{nextBefore:null,asOf:at+50_000}}});
      }
      case '/api/chart-current':quoteRequests++;return route.fulfill({json:{asOf:quoteAt,bars:[{
        openAt:at,open:'100',high:price,low:'99',close:price,turnover:'100',
        final:false,quality:'complete',revision:0,lastTradeAt:quoteAt}]}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByRole('navigation',{name:'Разделы',exact:true})
    .getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const plots=page.getByRole('region',{name:'Список наблюдения',exact:true}).locator('.watch-plot');
  await expect(plots).toHaveCount(4);
  await expect(plots.first().locator('canvas').first()).toBeVisible();
  await page.clock.fastForward(20_100);
  await expect.poll(()=>quoteRequests).toBeGreaterThan(0);
  await page.clock.runFor(100);
  for(const plot of await plots.all())
    await expect(plot.locator('canvas[data-observed-price="109.437"]').first()).toBeVisible();
  quoteAt=at+56_000;price='111.437';
  await page.clock.runFor(5100);
  for(const plot of await plots.all())
    await expect(plot.locator('canvas[data-observed-price="111.437"]').first()).toBeVisible();
});

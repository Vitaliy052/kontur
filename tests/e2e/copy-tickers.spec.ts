import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';

test('copies full tickers in expanded charts and watchlist rows without selecting the row',async({page})=>{
  const at=Date.now(),id='binance:usdt-perp:COPYUSDT';
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value:string)=>{
    (window as unknown as {copied:string}).copied=value;
  }}}));
  const bars=Array.from({length:60},(_,i)=>({openAt:Math.floor(at/180000)*180000-(60-i)*180000,
    open:'100',high:'104',low:'99',close:'102',turnover:'20000',quality:'complete',final:true,revision:0}));
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    if(JSON.parse(String(raw)).type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
  }));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins:[id],size:4,exchanges:['binance','bybit']}},signals:[],sources:{}}});
      case '/api/price-alerts':return route.fulfill({json:{alerts:[],events:[],cursor:0}});
      case '/api/telegram':return route.fulfill({json:{configured:false,connected:false,pending:0,failed:0}});
      case '/api/watchlist':return route.fulfill({json:['COPYUSDT','OTHERUSDT'].map(symbol=>({id:'binance:usdt-perp:'+symbol,exchange:'binance',symbol,turnover24h:'55000000',
        priceChange24h:2,trades24h:150,volatility24h:5,natr5m:1.4}))});
      case '/api/chart':return route.fulfill({json:{instrumentId:id,bars,oi:[],liq:[],signals:[],status:'Наблюдение',history:{nextBefore:null}}});
      case '/api/instrument-metrics':return route.fulfill({json:{turnover24h:'55000000',priceChange24h:2,natr5m:1.4,correlationBtc:null,funding:null}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  const tile=page.locator('.market-grid-card').filter({hasText:'COPYUSDT'}).first();
  await tile.getByRole('button',{name:/^Развернуть график/}).click();
  const single=page.getByRole('complementary',{name:'График инструмента'});
  await single.getByRole('button',{name:'Копировать COPYUSDT',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {copied:string}).copied)).toBe('COPYUSDT');
  await single.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.evaluate(()=>(window as unknown as {copied:string}).copied='');
  await tile.getByRole('button',{name:'Расширенный график',exact:true}).click();
  const expanded=page.getByRole('dialog',{name:'Расширенный график инструмента'});
  await expanded.getByRole('button',{name:'Копировать COPYUSDT',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {copied:string}).copied)).toBe('COPYUSDT');
  await expanded.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  await page.evaluate(()=>(window as unknown as {copied:string}).copied='');
  const other=page.locator('.watch-table').getByRole('button',{name:'Копировать OTHERUSDT',exact:true});
  await other.click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {copied:string}).copied)).toBe('OTHERUSDT');
  await expect(page.getByRole('heading',{name:'COPYUSDT',exact:true})).toBeVisible();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw new Error('denied');}},configurable:true}));
  await other.click();
  await expect(page.getByRole('status').filter({hasText:'Не удалось скопировать OTHERUSDT'})).toBeVisible();
});

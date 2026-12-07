import {expect,test,type Page} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

const at=Date.now(),id='binance:usdt-perp:BTCUSDT';
async function fixture(page:Page){
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{const m=JSON.parse(String(raw));if(m.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));if(m.type==='chart.subscribe')for(const instrumentId of m.ids)socket.send(JSON.stringify({type:'chart.snapshot',generation:m.generation,chart:{instrumentId,bars:Array.from({length:80},(_,i)=>({openAt:frameBucket(at,'3m')-(79-i)*frameMs('3m'),open:'100',high:'104',low:'99',close:'102',turnover:'2000',final:true,quality:'complete',revision:0})),signals:[],oi:[],liq:[],status:'Наблюдение'}}));}));
  await page.route('**/api/**',route=>{
    const u=new URL(route.request().url());
    switch(u.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'tips'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},workspace:{version:1,value:{pins:[id],size:4,exchanges:['binance']}},sources:{},signals:[]}});
      case '/api/watchlist':return route.fulfill({json:Array.from({length:27},(_,i)=>({id:`binance:usdt-perp:COIN${i}USDT`,exchange:'binance',symbol:`COIN${i}USDT`,priceChange24h:30-i,volatility24h:40,natr5m:2,turnover24h:'55000000',trades24h:15000}))});
      case '/api/chart':{
        const frame=(u.searchParams.get('frame')??'3m') as ChartFrame;
        const bars=Array.from({length:80},(_,i)=>({openAt:frameBucket(at,frame)-(79-i)*frameMs(frame),open:'100',high:'104',low:'99',close:'102',turnover:'2000',final:true,quality:'complete',revision:0}));
        return route.fulfill({json:{instrumentId:u.searchParams.get('instrumentId'),bars,signals:[],oi:[],liq:[],status:'Наблюдение',history:{nextBefore:null,asOf:at}}});
      }
      case '/api/instrument-metrics':return route.fulfill({json:{turnover24h:'55000000',priceChange24h:6,natr5m:.82,correlationBtc:.87,funding:null}});
      case '/api/price-alerts':return route.fulfill({json:{alerts:[],events:[],cursor:0}});
      case '/api/telegram':return route.fulfill({json:{configured:false,connected:false,pending:0,failed:0}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
}
for(const theme of ['dark','light'])test(`consistent tooltips on buttons and modal charts (${theme})`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('kontur.theme',theme),theme);
  await fixture(page);
  const card=page.getByTestId('signal-card');await expect(card.locator('canvas').first()).toBeVisible();
  const pin=card.getByRole('button',{name:'Открепить BTCUSDT',exact:true});
  await pin.hover();await expect(page.getByRole('tooltip')).toHaveText('Открепить');
  await expect(pin).not.toHaveAttribute('title');
  const tooltipId=await page.getByRole('tooltip').getAttribute('id');
  await expect(pin).toHaveAttribute('aria-describedby',tooltipId!);
  await page.keyboard.press('Escape');await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(pin).not.toHaveAttribute('aria-describedby');
  const tools=card.getByRole('button',{name:'Горизонтальный луч',exact:true});
  await tools.hover();await expect(page.getByRole('tooltip')).toHaveText('Горизонтальный луч');
  await card.getByRole('button',{name:'Расширенный график',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Расширенный график инструмента'});
  const open=dialog.locator('.watch-plot').first().getByRole('button',{name:'Развернуть 1м',exact:true});
  await open.hover();await expect(dialog.getByRole('tooltip')).toHaveText('Развернуть график');
  await expect(dialog.getByRole('tooltip')).toHaveClass(/app-tooltip/);
  await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.setViewportSize({width:380,height:780});
  const settings=page.getByRole('button',{name:'Настройки',exact:true});
  await page.keyboard.press('Tab');await settings.focus();await expect(page.getByRole('tooltip')).toHaveText('Настройки');
  const box=(await page.getByRole('tooltip').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(8);expect(box.x+box.width).toBeLessThanOrEqual(372);
  expect(box.y).toBeGreaterThanOrEqual(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(380);
  await page.screenshot({path:`output/tooltips-watchlist-focus/tooltip-${theme}.png`});
  await page.keyboard.press('Escape');await expect(page.getByRole('tooltip')).toHaveCount(0);
});
test('pagination boundaries use a normal cursor and no tooltip',async({page})=>{
  await fixture(page);await page.getByRole('button',{name:'Сетка',exact:true}).click();
  const pages=page.getByRole('navigation',{name:'Страницы сетки'}),previous=pages.getByRole('button',{name:'Предыдущая страница'}),next=pages.getByRole('button',{name:'Следующая страница'});
  await expect(previous).toBeDisabled();await previous.hover();await expect(previous).toHaveCSS('cursor','default');
  await expect(page.getByRole('tooltip')).toHaveCount(0);await expect(previous).not.toHaveAttribute('title');
  await next.click();await next.click();await expect(next).toBeDisabled();await next.hover();await expect(next).toHaveCSS('cursor','default');
  await expect(page.getByRole('tooltip')).toHaveCount(0);await expect(next).not.toHaveAttribute('data-tooltip');
  const ranking=page.getByRole('button',{name:'Волатильность',exact:true});await ranking.hover();await expect(page.getByRole('tooltip')).toHaveText('Диапазон цены за 24 часа относительно минимума');
  await page.mouse.move(0,0);await expect(page.getByRole('tooltip')).toHaveCount(0);
});

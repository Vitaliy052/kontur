import {expect,test} from '@playwright/test';
import type {Page,WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';

const at=Date.now(),id='binance:usdt-perp:SOLUSDT';
const signal:Signal={id:'theme-1',seq:1,instrumentId:id,ruleId:'volume',episodeKey:'t',settingsVersion:1,
  marketAt:at,createdAt:at,receivedAt:at,count24h:1,previousAt:null,evidence:{turnover:'100000',multiple:'4'}};
async function setup(page:Page){
  let feed:WebSocketRoute|undefined;
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket('**/ws',socket=>{feed=socket;socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:1}));
    if(message.type==='chart.subscribe'&&message.ids.includes(id))socket.send(JSON.stringify({type:'chart.snapshot',generation:message.generation,
      chart:{instrumentId:id,bars:[{openAt:frameBucket(at,'3m'),open:'100',high:'104',low:'99',close:'102',turnover:'20000',quality:'complete',revision:0,final:true}],
        oi:[],liq:[],signals:[signal],status:'Наблюдение'}}));
  });});
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:1,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},signals:[signal],sources:{}}});
      case '/api/watchlist':return route.fulfill({json:[{id,exchange:'binance',symbol:'SOLUSDT',
        turnover24h:'55000000',priceChange24h:2,trades24h:150,volatility24h:5,natr5m:1.4}]});
      case '/api/signals/theme-1':return route.fulfill({json:{context:[],panels:{oi:[],liq:[]},episode:null}});
      case '/api/drawings':return route.fulfill({json:[{id:'theme-ray',version:1,value:{kind:'ray',color:'white',
        from:{time:frameBucket(at,'3m')-60*180_000,price:'102'}}}]});
      case '/api/listings':return route.fulfill({json:{upcoming:[],archive:[],hasMoreArchive:false,reviews:[],
        binance:{state:'available',lastSuccessAt:at,lastAttemptAt:at},bybit:{state:'available',lastSuccessAt:at,lastAttemptAt:at}}});
      case '/api/chart':{
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        return route.fulfill({json:{instrumentId:id,bars:Array.from({length:80},(_,i)=>({
          openAt:frameBucket(at,frame)-(79-i)*frameMs(frame),open:'100',high:'104',low:'99',close:i%2?'102':'101',
          turnover:'20000',quality:'complete',revision:0,final:true})),oi:[],liq:[],signals:[signal],status:'Наблюдение',history:{nextBefore:null,asOf:at}}});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  return {errors,send:()=>feed!.send(JSON.stringify({type:'signal.created',signal:{...signal,id:'theme-2',seq:2}}))};
}
const plot='.chart-surface tr > td:nth-child(2) > div > canvas:first-child';
async function canvasBackground(page:Page){
  return page.locator(plot).first().evaluate(el=>{
    const data=(el as HTMLCanvasElement).getContext('2d')!.getImageData(2,2,1,1).data;
    return [...data];
  });
}
async function drawingPixels(page:Page,color:number[]){
  return page.locator(plot).first().evaluate((el,color)=>{
    const canvas=el as HTMLCanvasElement;
    const pixels=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;
    let count=0;
    for(let i=0;i<pixels.length;i+=4)if(color.every((value,j)=>pixels[i+j]===value))count++;
    return count;
  },color);
}

test('theme controls stay compact and keyboard accessible in exchange, linking and chart settings',async({page})=>{
  const {errors}=await setup(page);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Настройки'});
  const choose=(name:string)=>dialog.getByRole('button',{name,exact:true}).click();
  const panel=dialog.locator('.settings-dialog-panel');
  for(const [width,theme] of [[1280,'Тёмная'],[380,'Светлая']] as const){
    await page.setViewportSize({width,height:800});
    await choose('Оформление');
    await dialog.getByRole('radio',{name:theme,exact:true}).check();
    await choose('Биржи');
    const enabled=dialog.getByRole('group',{name:'Binance',exact:true}).getByRole('checkbox');
    await expect(enabled).toHaveCSS('width','16px');
    await enabled.press('Space');
    await expect(enabled).not.toBeChecked();
    await enabled.press('Space');
    await expect(enabled).toBeChecked();
    await choose('Линковка');
    const select=dialog.getByLabel('Группа по умолчанию',{exact:true});
    if(await page.evaluate(()=>CSS.supports('appearance:base-select')&&CSS.supports('selector(::picker(select))'))){
      await select.click();
      await expect(select.locator('option[value="2"]')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
    }
    await choose('Графики');
    await expect(dialog.locator('select').first()).toBeVisible();
    expect(await panel.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});

test('switches the whole dashboard to light, persists it and restores the original dark theme',async({page})=>{
  const {errors,send}=await setup(page);
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Оформление',exact:true}).click();
  await expect(page.getByRole('radio',{name:'Тёмная',exact:true})).toBeChecked();
  await page.getByRole('radio',{name:'Светлая',exact:true}).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await expect(page.locator('html')).toHaveCSS('background-color','rgb(237, 242, 247)');
  await expect(page.getByRole('button',{name:'Сохранить настройки',exact:true})).toHaveCount(0);
  send();await expect(page.locator('.signal-toast')).toBeVisible();
  await page.screenshot({path:'test-results/light-settings.png',fullPage:true});
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  for(const name of ['Скринер','Сетка','Список наблюдения','Листинги']){
    await nav.getByRole('button',{name:new RegExp('^'+name)}).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme','light');
    if(['Скринер','Сетка','Список наблюдения'].includes(name)){
      await expect(page.locator(plot).first()).toBeVisible();
      await expect.poll(()=>canvasBackground(page)).toEqual([255,255,255,255]);
    }
    if(name==='Скринер'){
      await expect.poll(()=>drawingPixels(page,[52,70,93])).toBeGreaterThan(20);
      const box=(await page.locator(plot).first().boundingBox())!;
      await page.mouse.move(box.x+box.width*.5,box.y+box.height*.4);
      await expect(page.locator('.chart-crosshair-center').first()).toBeVisible();
      await expect(page.locator('.chart-crosshair-center').first()).toHaveCSS('background-image',/rgb\(52, 70, 93\)/);
    }
    if(name==='Список наблюдения')await expect(page.locator('.watch-sidebar')).toHaveCSS('background-color','rgb(255, 255, 255)');
    if(name==='Листинги')await expect(page.locator('.listing-box').first()).toHaveCSS('background-color','rgb(255, 255, 255)');
  }
  await nav.getByRole('button',{name:'Скринер',exact:true}).click();
  await page.getByRole('button',{name:'Расширенный график',exact:true}).first().click();
  await expect(page.getByRole('dialog')).toHaveCSS('background-color','rgb(255, 255, 255)');
  await expect.poll(()=>canvasBackground(page)).toEqual([255,255,255,255]);
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.screenshot({path:'test-results/light-screener.png',fullPage:true});
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await expect(page.locator(plot).first()).toBeVisible();
  const canvas=await page.locator(plot).first().elementHandle();
  // A preference change from another tab recolors an existing chart in place.
  await page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'kontur.theme',newValue:'dark'})));
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect.poll(()=>canvasBackground(page)).toEqual([9,10,11,255]);
  await expect.poll(()=>drawingPixels(page,[238,242,250])).toBeGreaterThan(20);
  expect(await canvas!.evaluate(el=>el.isConnected)).toBe(true);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Оформление',exact:true}).click();
  await page.getByRole('radio',{name:'Светлая',exact:true}).check();
  await page.getByRole('radio',{name:'Тёмная',exact:true}).check();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  expect(errors).toEqual([]);
});

test('restores the saved light theme on the login screen',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('kontur.theme','light'));
  await page.route('**/api/session',route=>route.fulfill({status:401,json:{error:'Войдите'}}));
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Контур',exact:true})).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await expect(page.locator('.login')).toHaveCSS('background-color','rgb(255, 255, 255)');
  await expect(page.getByLabel('Пароль владельца')).toHaveCSS('background-color','rgb(255, 255, 255)');
});

test('uses dark by default for an invalid saved theme',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('kontur.theme','unknown'));
  await setup(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect(page.locator(plot).first()).toBeVisible();
  await expect.poll(()=>canvasBackground(page)).toEqual([9,10,11,255]);
});

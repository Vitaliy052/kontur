import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {PriceAlert} from '../../packages/contracts/src/price-alerts.ts';
import type {WebSocketRoute} from '@playwright/test';

test('buffers a live event beyond a delayed recovery snapshot without replaying older events',async({page})=>{
  const at=Date.now(),instrumentId='binance:usdt-perp:BTCUSDT';
  await page.clock.install();
  await page.addInitScript(()=>{
    localStorage.setItem('kontur.priceAlerts',JSON.stringify({sound:'single',volume:.5}));
    let played=0;const start=OscillatorNode.prototype.start;
    OscillatorNode.prototype.start=function(when=0){played++;start.call(this,when);};
    Object.defineProperty(window,'priceNotesPlayed',{get:()=>played});
  });
  const event=(seq:number)=>({id:'buffer-'+seq,seq,alertId:'p1',instrumentId,level:'103',price:'103.01',direction:'up',marketAt:at,createdAt:at});
  const sockets:WebSocketRoute[]=[];
  let requests=0,hold=false,held=false,release:()=>void=()=>{};
  const delivery=new Promise<void>(resolve=>{release=resolve;});
  await page.routeWebSocket('**/ws',socket=>{sockets.push(socket);socket.onMessage(raw=>{
    if(JSON.parse(String(raw)).type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready'}));
  });});
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},sources:{},signals:[]}});
      case '/api/price-alerts':{
        requests++;
        if(hold&&!held){held=true;await delivery;return route.fulfill({json:{alerts:[],events:[event(5)],cursor:5}});}
        return route.fulfill({json:{alerts:[],events:[event(hold?6:5)],cursor:hold?6:5}});
      }
      case '/api/telegram':return route.fulfill({json:{configured:false,connected:false,pending:0,failed:0}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await expect.poll(()=>requests).toBeGreaterThanOrEqual(2);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'Настройки'});
  await page.clock.fastForward(11000);
  hold=true;sockets[0].close();
  await page.clock.fastForward(2000);
  await expect.poll(()=>held).toBe(true);
  sockets[1].send(JSON.stringify({type:'price-alert.created',event:event(5)}));
  sockets[1].send(JSON.stringify({type:'price-alert.created',event:event(6)}));
  sockets[1].send(JSON.stringify({type:'price-alert.changed',alertId:'p1'}));
  await page.clock.fastForward(3000);
  await expect(settings.locator('.price-alert-toast')).toHaveCount(0);
  expect(await page.evaluate(()=>Reflect.get(window,'priceNotesPlayed'))).toBe(0);
  release();
  await expect(settings.locator('.price-alert-toast')).toHaveCount(1);
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'priceNotesPlayed'))).toBe(1);
  sockets[1].send(JSON.stringify({type:'price-alert.created',event:event(6)}));
  await expect(settings.locator('.price-alert-toast')).toHaveCount(1);
  await page.clock.fastForward(1000);
  sockets[1].send(JSON.stringify({type:'price-alert.created',event:event(7)}));
  await expect(settings.locator('.price-alert-toast')).toHaveCount(2);
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'priceNotesPlayed'))).toBe(2);
});

test('disconnected Telegram can be disabled on an existing price level before saving a new price',async({page})=>{
  const instrumentId='binance:usdt-perp:BTCUSDT',at=Date.now();
  let alert:PriceAlert={id:'telegram-level',instrumentId,version:4,price:'103',telegram:true,enabled:true,createdAt:at,triggeredAt:null};
  let saved:unknown;
  const bars=Array.from({length:80},(_,i)=>({openAt:Math.floor(at/180000)*180000-(79-i)*180000,
    open:'100',high:'104',low:'99',close:'102',turnover:'2000',final:i<79,quality:'complete',revision:0}));
  const chart={instrumentId,signals:[],bars,oi:[],liq:[],status:'Наблюдение',history:{asOf:at,nextBefore:null}};
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready'}));
    if(message.type==='chart.subscribe')socket.send(JSON.stringify({type:'chart.snapshot',generation:message.generation,chart}));
  }));
  await page.route('**/api/**',route=>{
    const request=route.request(),url=new URL(request.url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},workspace:{version:1,value:{pins:[instrumentId],size:9,exchanges:['binance','bybit']}},sources:{},signals:[]}});
      case '/api/chart':return route.fulfill({json:chart});
      case '/api/chart-current':return route.fulfill({json:{bars,asOf:at}});
      case '/api/telegram':return route.fulfill({json:{configured:true,connected:false,pending:0,failed:0}});
      case '/api/price-alerts':return route.fulfill({json:{alerts:[alert],events:[],cursor:0}});
      case '/api/price-alerts/telegram-level':{
        const body=request.postDataJSON();saved=body;
        if(body.telegram)return route.fulfill({status:400,json:{error:'Telegram не подключён'}});
        alert={...alert,...body,version:alert.version+1};return route.fulfill({json:alert});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByTestId('signal-card').getByRole('button',{name:'Ценовые уровни',exact:true}).click();
  const list=page.getByRole('dialog',{name:'Ценовые уровни'});
  await list.getByRole('button',{name:'Изменить',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Сигнальный уровень'}),telegram=editor.getByLabel('Telegram',{exact:true});
  await expect(telegram).toBeChecked();
  await expect(telegram).toBeEnabled();
  await telegram.uncheck();
  await expect(telegram).toBeDisabled();
  await editor.getByLabel('Цена уровня').fill('101.25');
  await editor.getByRole('button',{name:'Сохранить уровень'}).click();
  await expect(editor).toHaveCount(0);
  expect(saved).toEqual({expectedVersion:4,price:'101.25',telegram:false});
  await expect(list.getByText('101.25',{exact:true})).toBeVisible();
  expect(alert.telegram).toBe(false);
});

test('price tool confirms precise level separately from drawings and supports edit, rearm and delete',async({page})=>{
  const instrumentId='binance:usdt-perp:BTCUSDT',at=Date.now();
  await page.addInitScript(()=>{
    localStorage.setItem('kontur.drawingKeys',JSON.stringify({ray:'KeyA'}));
    const stroke=CanvasRenderingContext2D.prototype.stroke;
    const rendered=new Set<HTMLCanvasElement>();
    CanvasRenderingContext2D.prototype.stroke=function(this:CanvasRenderingContext2D,path?:Path2D){
      if(this.strokeStyle==='#f59e0b'&&this.getLineDash().length>0)rendered.add(this.canvas);
      if(path)stroke.call(this,path);else (stroke as ()=>void).call(this);
    };
    Object.defineProperty(window,'orangeDashedCanvases',{get:()=>[...rendered].filter(canvas=>canvas.isConnected).length});
  });
  const signal={id:'historical',seq:1,instrumentId,ruleId:'volume',episodeKey:'t',settingsVersion:1,marketAt:at-120000,createdAt:at,receivedAt:at,count24h:1,previousAt:null,evidence:{turnover:'100000',multiple:'4'}};
  let alerts:PriceAlert[]=[];
  const bars=Array.from({length:80},(_,i)=>({openAt:Math.floor(at/180000)*180000-(79-i)*180000,
    open:'100',high:'104',low:'99',close:'102',turnover:'2000',final:i<79,quality:'complete',revision:0}));
  const chart={instrumentId,signals:[],bars,oi:[],liq:[],status:'Наблюдение',history:{asOf:at,nextBefore:null}};
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready'}));
    if(message.type==='chart.subscribe')socket.send(JSON.stringify({type:'chart.snapshot',generation:message.generation,chart}));
  }));
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),body=request.postData()?request.postDataJSON():undefined;
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},workspace:{version:1,value:{pins:[instrumentId],size:9,exchanges:['binance','bybit']}},sources:{},signals:[signal]}});
      case '/api/signals/historical':return route.fulfill({json:{context:bars,panels:{oi:[],liq:[]},episode:null}});
      case '/api/chart':return route.fulfill({json:chart});
      case '/api/chart-current':return route.fulfill({json:{bars,asOf:at}});
      case '/api/drawings':expect(request.method()).toBe('GET');return route.fulfill({json:[]});
      case '/api/telegram':return route.fulfill({json:{configured:false,connected:false,pending:0,failed:0}});
      case '/api/price-alerts':
        if(request.method()==='GET')return route.fulfill({json:{alerts,events:[],cursor:0}});
        alerts=[{id:'p1',version:1,instrumentId,price:body.price,telegram:body.telegram,enabled:true,createdAt:at,triggeredAt:null}];
        return route.fulfill({status:201,json:alerts[0]});
      case '/api/price-alerts/p1':
        expect(body.expectedVersion).toBe(alerts[0].version);
        if(request.method()==='DELETE'){alerts=[];return route.fulfill({status:204});}
        alerts=[{...alerts[0],...body,version:alerts[0].version+1}];return route.fulfill({json:alerts[0]});
    }
    return route.fulfill({json:[]});
  });
  await page.goto('/');
  const chartNode=page.getByTestId('signal-card').locator('.chart');
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Горячие клавиши',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Горизонтальный луч',exact:true})).toHaveValue('A');
  await expect(page.getByRole('textbox',{name:'Сигнальный уровень',exact:true})).toHaveValue('');
  await page.getByRole('textbox',{name:'Сигнальный уровень',exact:true}).press('KeyB');
  await page.keyboard.press('Escape');
  await chartNode.hover();
  await page.keyboard.press('KeyB');
  await expect(chartNode.getByRole('button',{name:'Сигнальный уровень',exact:true})).toHaveAttribute('aria-pressed','true');
  const plot=chartNode.locator('.chart-surface canvas').first(),box=(await plot.boundingBox())!;
  await page.mouse.click(box.x+box.width*.5,box.y+box.height*.4);
  const editor=page.getByRole('dialog',{name:'Сигнальный уровень'});
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel('Telegram')).toBeDisabled();
  await editor.getByLabel('Цена уровня').fill('103.000000000001');
  await editor.getByRole('button',{name:'Создать уровень'}).click();
  await expect(editor).toHaveCount(0);
  expect(alerts[0].price).toBe('103.000000000001');
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'orangeDashedCanvases'))).toBeGreaterThan(0);
  await chartNode.getByRole('button',{name:'Ценовые уровни'}).click();
  const list=page.getByRole('dialog',{name:'Ценовые уровни'});
  await list.getByRole('button',{name:'Изменить'}).click();
  await editor.getByLabel('Цена уровня').fill('101.25');
  await editor.getByRole('button',{name:'Сохранить уровень'}).click();
  await expect(list.getByText('101.25',{exact:true})).toBeVisible();
  await list.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.getByTestId('signal-card').getByRole('button',{name:'Расширенный график',exact:true}).click();
  const expanded=page.getByRole('dialog',{name:'Расширенный график инструмента'});
  await expect(expanded.getByRole('button',{name:'Ценовые уровни',exact:true})).toHaveCount(4);
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'orangeDashedCanvases'))).toBeGreaterThanOrEqual(4);
  await expanded.screenshot({path:'output/price-alerts/four-timeframes.png'});
  await expanded.getByRole('button',{name:'Ценовые уровни',exact:true}).nth(2).click();
  await expect(list.getByText('101.25',{exact:true})).toBeVisible();
  await list.getByRole('button',{name:'Приостановить'}).click();
  await list.getByRole('button',{name:'Включить заново'}).click();
  expect(alerts[0].enabled).toBe(true);
  await list.getByRole('button',{name:'Удалить'}).click();
  await expect(list.getByText('Уровней пока нет')).toBeVisible();
  await list.getByRole('button',{name:'Закрыть',exact:true}).click();
  await expanded.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.getByTestId('signal-card').locator('.evidence').click();
  const historical=page.getByRole('complementary',{name:'График инструмента'});
  await historical.getByRole('button',{name:'Сигнальный уровень',exact:true}).click();
  const historicalPlot=historical.locator('.chart-surface canvas').first(),historicalBox=(await historicalPlot.boundingBox())!;
  await page.mouse.click(historicalBox.x+historicalBox.width*.5,historicalBox.y+historicalBox.height*.4);
  await expect(editor).toContainText('Прошлые пересечения на историческом графике не учитываются');
  await expect(editor).toContainText('Последняя рыночная цена: 102');
  await editor.screenshot({path:'output/price-alerts/historical-confirmation.png'});
  await editor.getByRole('button',{name:'Закрыть',exact:true}).click();
});

test('live price events notify on settings, respect independent mute and restore silently after reconnect',async({page})=>{
  const at=Date.now(),instrumentId='binance:usdt-perp:BTCUSDT';
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    localStorage.setItem('kontur.priceAlerts',JSON.stringify({sound:'off',volume:.6}));
    let played=0;const start=OscillatorNode.prototype.start;
    OscillatorNode.prototype.start=function(when=0){played++;start.call(this,when);};
    Object.defineProperty(window,'priceNotesPlayed',{get:()=>played});
  });
  const event=(seq:number)=>({id:'event-'+seq,seq,alertId:'p1',instrumentId,level:'103',price:'103.01',direction:'up',marketAt:at,createdAt:at});
  let cursor=5,snapshots=0;const sockets:WebSocketRoute[]=[];
  await page.routeWebSocket('**/ws',socket=>{sockets.push(socket);socket.onMessage(raw=>{
    if(JSON.parse(String(raw)).type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready'}));
  });});
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},sources:{},signals:[]}});
      case '/api/price-alerts':snapshots++;return route.fulfill({json:{alerts:[],events:[event(cursor)],cursor}});
      case '/api/telegram':return route.fulfill({json:{configured:false,connected:false,pending:0,failed:0}});
      case '/api/chart':return route.fulfill({json:{instrumentId,bars:[],oi:[],liq:[],signals:[],status:'История',history:{nextBefore:null}}});
      case '/api/chart-current':return route.fulfill({json:{bars:[],asOf:at}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await expect.poll(()=>snapshots).toBeGreaterThanOrEqual(2);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Уведомления',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'Настройки'});
  const played=()=>page.evaluate(()=>Reflect.get(window,'priceNotesPlayed') as number);
  await expect(page.getByLabel('Звуковой сигнал')).toHaveValue('double');
  await expect(page.getByLabel('Звук ценового уровня')).toHaveValue('off');
  sockets[0].send(JSON.stringify({type:'price-alert.created',event:event(5)}));
  await expect(settings.locator('.price-alert-toast')).toHaveCount(0);
  sockets[0].send(JSON.stringify({type:'price-alert.created',event:event(6)}));
  await expect(settings.locator('.price-alert-toast')).toHaveCount(1);
  expect(await played()).toBe(0);
  sockets[0].send(JSON.stringify({type:'price-alert.created',event:event(6)}));
  await expect(settings.locator('.price-alert-toast')).toHaveCount(1);
  await settings.getByRole('button',{name:'Скрыть ценовое уведомление'}).click();
  await page.getByLabel('Звук ценового уровня').selectOption('glass');
  await page.getByLabel(/Громкость ценового уровня/).fill('0');
  sockets[0].send(JSON.stringify({type:'price-alert.created',event:event(7)}));
  await expect(settings.locator('.price-alert-toast')).toHaveCount(1);
  expect(await played()).toBe(0);
  await settings.getByRole('button',{name:'Скрыть ценовое уведомление'}).click();
  cursor=8;const before=snapshots;
  sockets[0].close();
  await expect.poll(()=>sockets.length).toBe(2);
  await expect.poll(()=>snapshots).toBeGreaterThan(before);
  sockets[1].send(JSON.stringify({type:'price-alert.created',event:event(8)}));
  await expect(settings.locator('.price-alert-toast')).toHaveCount(0);
  await page.getByLabel(/Громкость ценового уровня/).fill('60');
  await page.getByRole('button',{name:'Прослушать ценовой уровень',exact:true}).click();
  await expect.poll(played).toBe(3);
  sockets[1].send(JSON.stringify({type:'price-alert.created',event:event(9)}));
  await expect(settings.locator('.price-alert-toast')).toHaveCount(1);
  await expect.poll(played).toBe(6);
  await settings.getByRole('button',{name:'Открыть график ценового уровня'}).click();
  await expect(settings).toHaveCount(0);
  await expect(page.getByRole('complementary',{name:'График инструмента'})).toContainText('BTCUSDT');
  expect(errors).toEqual([]);
});

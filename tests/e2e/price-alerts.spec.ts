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

for(const connected of [false,true])test(`price level places immediately, dims on trigger and deletes with right click (Telegram ${connected})`,async({page})=>{
  const instrumentId='binance:usdt-perp:BTCUSDT',at=Date.now();
  await page.setViewportSize({width:1280,height:900});
  await page.addInitScript(()=>{
    localStorage.setItem('kontur.drawingKeys',JSON.stringify({priceAlert:'KeyB'}));
    const stroke=CanvasRenderingContext2D.prototype.stroke,fillText=CanvasRenderingContext2D.prototype.fillText;
    const styles=new Set<string>(),labels=new Set<string>();
    CanvasRenderingContext2D.prototype.stroke=function(this:CanvasRenderingContext2D,path?:Path2D){styles.add(String(this.strokeStyle));return Reflect.apply(stroke,this,path?[path]:[]);};
    CanvasRenderingContext2D.prototype.fillText=function(this:CanvasRenderingContext2D,...args:Parameters<typeof fillText>){labels.add(args[0]);return Reflect.apply(fillText,this,args);};
    Object.defineProperty(window,'levelStyles',{get:()=>[...styles]});
    Object.defineProperty(window,'levelLabels',{get:()=>[...labels]});
  });
  let alerts:PriceAlert[]=[],attempts=0,patches=0,fail=false,hold=false,release:()=>void=()=>{};
  let socket:WebSocketRoute;
  const delivery=new Promise<void>(resolve=>{release=resolve;});
  const bars=Array.from({length:80},(_,i)=>({openAt:Math.floor(at/180000)*180000-(79-i)*180000,
    open:'100',high:'104',low:'99',close:'102',turnover:'2000',final:i<79,quality:'complete',revision:0}));
  const chart={instrumentId,signals:[],bars,oi:[],liq:[],status:'Наблюдение',history:{asOf:at,nextBefore:null}};
  await page.routeWebSocket('**/ws',ws=>{socket=ws;ws.onMessage(raw=>{
    const m=JSON.parse(String(raw));if(m.type==='feed.subscribe')ws.send(JSON.stringify({type:'feed.ready',cursor:0}));
    if(m.type==='chart.subscribe')ws.send(JSON.stringify({type:'chart.snapshot',generation:m.generation,chart}));
  });});
  await page.route('**/api/**',async route=>{
    const request=route.request(),u=new URL(request.url());
    switch(u.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:profile},workspace:{version:1,value:{pins:[instrumentId],size:9,exchanges:['binance']}},sources:{},signals:[]}});
      case '/api/chart':return route.fulfill({json:chart});
      case '/api/chart-current':return route.fulfill({json:{bars,asOf:at}});
      case '/api/telegram':return route.fulfill({json:{configured:connected,connected,pending:0,failed:0}});
      case '/api/drawings':expect(request.method()).toBe('GET');return route.fulfill({json:[]});
      case '/api/price-alerts':{
        if(request.method()==='GET')return route.fulfill({json:{alerts,events:[],cursor:0}});
        attempts++;if(hold)await delivery;
        if(fail)return route.fulfill({status:503,json:{error:'Не удалось сохранить уровень'}});
        const body=request.postDataJSON();expect(body.telegram).toBe(connected);
        alerts=[...alerts,{id:'p'+attempts,version:1,instrumentId,price:body.price,telegram:body.telegram,enabled:true,createdAt:at,triggeredAt:null}];
        return route.fulfill({status:201,json:alerts.at(-1)});
      }
      default:if(u.pathname.startsWith('/api/price-alerts/')){
        const id=u.pathname.split('/').at(-1)!;
        if(request.method()==='PATCH'){
          patches++;const body=request.postDataJSON();expect(body.enabled).toBe(alerts.find(a=>a.id===id)!.enabled);expect(body.expectedVersion).toBe(alerts.find(a=>a.id===id)!.version);
          if(fail)return route.fulfill({status:503,json:{error:'Не удалось переместить уровень'}});
          alerts=alerts.map(a=>a.id===id?{...a,price:body.price,version:a.version+1}:a);
          return route.fulfill({json:alerts.find(a=>a.id===id)});
        }
        expect(request.method()).toBe('DELETE');
        expect(request.postDataJSON().expectedVersion).toBe(alerts.find(a=>a.id===id)!.version);
        if(fail)return route.fulfill({status:503,json:{error:'Не удалось удалить уровень'}});
        alerts=alerts.filter(a=>a.id!==id);return route.fulfill({status:204});
      }
      return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  const node=page.getByTestId('signal-card').locator('.chart'),tool=node.getByRole('button',{name:'Сигнальный уровень',exact:true});
  await expect(node.locator('canvas').first()).toBeVisible();
  const compactTools=node.getByRole('group',{name:'Инструменты рисования'});
  await compactTools.getByRole('button',{name:'Скрыть инструменты'}).click();
  expect((await compactTools.boundingBox())!.width).toBeLessThanOrEqual(30);
  await compactTools.getByRole('button',{name:'Показать инструменты'}).click();
  await expect(node.getByRole('button',{name:'Ценовые уровни',exact:true})).toHaveCount(0);
  const plot=node.locator('.chart-surface canvas').first(),box=(await plot.boundingBox())!;
  await node.hover();await page.keyboard.press('KeyB');
  await expect(tool).toHaveAttribute('aria-pressed','true');
  hold=true;
  const click=()=>page.mouse.click(box.x+box.width*.5,box.y+box.height*.4);
  await click();await click();await expect.poll(()=>attempts).toBe(1);
  hold=false;release();
  await expect.poll(()=>alerts.length).toBe(1);
  await expect(tool).toHaveAttribute('aria-pressed','false');
  await expect(page.getByRole('dialog',{name:'Сигнальный уровень'})).toHaveCount(0);
  await page.mouse.move(box.x+box.width*.8,box.y+box.height*.8);
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'levelStyles'))).toContain('#f59e0b');
  expect(await page.evaluate(()=>Reflect.get(window,'levelLabels'))).not.toEqual(expect.arrayContaining([expect.stringMatching(/Уровень|Сработал/)]));
  if(connected){
    const switchTheme=(newValue:string)=>page.evaluate(newValue=>{
      window.dispatchEvent(new StorageEvent('storage',{key:'kontur.theme',newValue}));
    },newValue);
    await switchTheme('light');
    await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'levelStyles'))).toContain('#b45309');
    await page.mouse.move(box.x+box.width*.72,box.y+box.height*.4);
    await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'levelStyles'))).toContain('#903707');
    await switchTheme('dark');
  }
  const price=alerts[0].price;expect(Number(price)).toBeGreaterThan(99);expect(Number(price)).toBeLessThan(104);
  const x=box.x+box.width*.72;
  await page.mouse.move(x,box.y+box.height*.4);
  await expect(node.locator('.chart-surface')).toHaveAttribute('data-drawing-cursor','grab');
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'levelStyles'))).toContain('#ffc45c');
  await page.mouse.down();await page.mouse.move(x,box.y+box.height*.55,{steps:5});
  expect(patches).toBe(0);expect(alerts[0].price).toBe(price);
  const previewVisible=()=>plot.evaluate(canvas=>{
    const c=canvas as HTMLCanvasElement,ctx=c.getContext('2d')!;
    const x=Math.floor(c.width*.82),y=Math.floor(c.height*.55);
    const strip=ctx.getImageData(x-6,y-4,13,9).data;
    for(let i=0;i<strip.length;i+=4)if(strip[i]>230&&strip[i+1]>110&&strip[i+1]<220&&strip[i+2]<130)return true;
    return false;
  });
  await expect.poll(previewVisible).toBe(true);
  const refreshed=page.waitForResponse(response=>response.url().endsWith('/api/price-alerts')&&response.request().method()==='GET');
  socket!.send(JSON.stringify({type:'price-alert.changed',alertId:alerts[0].id}));await refreshed;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  expect(await previewVisible()).toBe(true);
  await page.mouse.up();await expect.poll(()=>patches).toBe(1);
  await expect.poll(()=>Number(alerts[0].price)).toBeLessThan(Number(price));
  expect(alerts[0]).toMatchObject({enabled:true,telegram:connected});
  const moved=alerts[0].price;
  await page.mouse.move(x,box.y+box.height*.55);await page.mouse.down();
  await page.mouse.move(x,box.y+box.height*.65,{steps:4});await page.keyboard.press('Escape');await page.mouse.up();
  expect(patches).toBe(1);expect(alerts[0].price).toBe(moved);
  fail=true;await page.mouse.move(x,box.y+box.height*.55);await page.mouse.down();
  await page.mouse.move(x,box.y+box.height*.62,{steps:3});await page.mouse.up();
  await expect(node.getByRole('alert')).toContainText('Не удалось переместить');expect(alerts[0].price).toBe(moved);fail=false;
  alerts=[{...alerts[0],enabled:false,triggeredAt:at,version:alerts[0].version+1}];
  socket!.send(JSON.stringify({type:'price-alert.changed',alertId:alerts[0].id}));
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'levelStyles'))).toContain('rgba(184, 121, 36, 0.6)');
  await page.mouse.move(x,box.y+box.height*.55);await page.mouse.down();
  await page.mouse.move(x,box.y+box.height*.58,{steps:3});await page.mouse.up();
  await expect.poll(()=>alerts[0].version).toBe(4);expect(alerts[0].enabled).toBe(false);
  // Clicking away must not delete the line. A failure at the line keeps it available for retry.
  await page.mouse.click(box.x+box.width*.7,box.y+box.height*.7,{button:'right'});expect(alerts).toHaveLength(1);
  fail=true;await page.mouse.click(box.x+box.width*.7,box.y+box.height*.58,{button:'right'});
  await expect(node.getByRole('alert')).toContainText('Не удалось удалить');expect(alerts).toHaveLength(1);
  fail=false;await page.mouse.click(box.x+box.width*.7,box.y+box.height*.58,{button:'right'});
  await expect.poll(()=>alerts.length).toBe(0);
  fail=true;await tool.click();await click();await expect(node.getByRole('alert')).toContainText('Не удалось сохранить');
  fail=false;await click();await expect.poll(()=>alerts.length).toBe(1);
  await page.getByTestId('signal-card').getByRole('button',{name:'Расширенный график',exact:true}).click();
  const expanded=page.getByRole('dialog',{name:'Расширенный график инструмента'});
  await expect(expanded.getByRole('button',{name:'Сигнальный уровень',exact:true})).toHaveCount(4);
  await expect(expanded.getByRole('button',{name:'Ценовые уровни',exact:true})).toHaveCount(0);
  await expanded.screenshot({path:`output/viewport-level-tools/level-${connected}.png`});
  const controls=expanded.getByRole('group',{name:'Инструменты рисования'}).first();
  await controls.getByRole('button',{name:'Скрыть инструменты'}).click();
  expect((await controls.boundingBox())!.width).toBeLessThanOrEqual(30);
  await expect(controls.getByRole('button',{name:'Показать инструменты'})).toBeVisible();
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

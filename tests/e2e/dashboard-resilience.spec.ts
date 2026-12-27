import {expect,test} from '@playwright/test';
import type {Page,WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';

const instrumentId='binance:usdt-perp:SOLUSDT';
const signal=(seq:number):Signal=>({instrumentId,ruleId:'volume',seq,id:String(seq),marketAt:1,receivedAt:1,
  createdAt:1,episodeKey:'sol',settingsVersion:1,previousAt:null,count24h:1,evidence:{multiple:2,turnover:100}});
const rows=Array.from({length:121},(_,i)=>{
  const symbol='TEST'+String(i).padStart(3,'0')+'USDT';
  return {symbol,exchange:'binance',id:'binance:usdt-perp:'+symbol,natr5m:121-i,
    turnover24h:'10000',priceChange24h:1,trades24h:10,volatility24h:2};
});
async function setup(page:Page){
  const cursors:number[]=[],generations:number[]=[];
  const sockets:WebSocketRoute[]=[],errors:string[]=[],requests:string[]=[],subscriptions:string[][]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket('**/ws',socket=>{
    sockets.push(socket);
    socket.onMessage(raw=>{
      const message=JSON.parse(String(raw));
      if(message.type==='feed.subscribe')cursors.push(message.afterSeq);
      if(message.type==='chart.subscribe'){subscriptions.push(message.ids);generations.push(message.generation);}
    });
  });
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url()),path=url.pathname.slice(5);
    requests.push(path);
    switch(path){
      case 'session':return route.fulfill({json:{csrf:'test'}});
      case 'bootstrap':return route.fulfill({json:{cursor:0,signals:[],settings:{version:1,effectiveAt:0,value:profile},
        workspace:{version:1,value:{pins:[instrumentId],size:9,exchanges:['binance']}},sources:{}}});
      case 'watchlist':return route.fulfill({json:rows});
      case 'chart-current':return route.fulfill({json:{bars:[],asOf:Date.now()}});
      case 'chart':return route.fulfill({json:{instrumentId:url.searchParams.get('instrumentId'),
        bars:[{openAt:18000000,open:'1',high:'2',low:'1',close:'2',turnover:'100',quality:'complete',final:true,revision:0}],
        oi:[],liq:[],signals:[],status:'Наблюдение'}});
      case 'price-alerts':return route.fulfill({json:{alerts:[],events:[],cursor:0}});
      case 'listings':return route.fulfill({json:{upcoming:[],archive:[],reviews:[]}});
      default:return route.fulfill({json:[]});
    }
  });
  return {sockets,errors,requests,subscriptions,cursors,generations};
}
const hide=(page:Page,hidden:boolean)=>page.evaluate(value=>{
  Object.defineProperty(document,'hidden',{configurable:true,value});
  document.dispatchEvent(new Event('visibilitychange'));
},hidden);

test('reconnect resumes at the last signal and only alerts after feed.ready',async({page})=>{
  const {sockets,cursors,generations,errors}=await setup(page);
  await page.addInitScript(()=>localStorage.setItem('kontur.signalAlerts',JSON.stringify({muted:true})));
  await page.goto('/');
  await expect.poll(()=>cursors).toEqual([0]);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const send=(seq:number)=>sockets.at(-1)!.send(JSON.stringify({type:'signal.created',signal:signal(seq)}));
  send(3);
  sockets[0].send(JSON.stringify({type:'feed.ready',cursor:3}));
  await expect(page.getByText('В эфире',{exact:true})).toBeVisible();
  const old=generations.at(-1);
  await sockets[0].close();
  await expect.poll(()=>cursors).toEqual([0,3]);
  await expect.poll(()=>generations.at(-1)).toBeGreaterThan(old!);
  const count=generations.length;
  sockets[1].send(JSON.stringify({type:'chart.invalidate',generation:old,instrumentId}));
  send(4);
  sockets[1].send(JSON.stringify({type:'feed.ready',cursor:4}));
  send(4);send(5);send(5);
  await expect(page.locator('.signal-toast')).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(generations).toHaveLength(count);
  expect(errors).toEqual([]);
});

test('resync replaces the cursor without rolling back a concurrent workspace save',async({page})=>{
  const {sockets,cursors}=await setup(page);
  await page.goto('/');
  await expect.poll(()=>cursors).toEqual([0]);
  const gate=Promise.withResolvers<void>();
  const loading=Promise.withResolvers<void>();
  await page.route('**/api/bootstrap',async route=>{
    loading.resolve();
    await gate.promise;
    await route.fulfill({json:{cursor:42,signals:[],settings:{version:1,effectiveAt:0,value:profile},
      workspace:{version:1,value:{pins:[instrumentId],size:9,exchanges:['binance']}},sources:{}}});
  });
  await page.route('**/api/workspace',route=>route.fulfill({json:{version:2,value:route.request().postDataJSON().value}}));
  sockets[0].send(JSON.stringify({type:'resync.required'}));
  await loading.promise;
  const small=page.getByRole('button',{name:'2×2',exact:true}).first();
  await small.click();
  await expect(small).toHaveAttribute('aria-pressed','true');
  gate.resolve();
  await expect.poll(()=>cursors).toEqual([0,42]);
  await expect(small).toHaveAttribute('aria-pressed','true',{timeout:1000});
});

test('a workspace conflict loads the latest version before the next change',async({page})=>{
  await setup(page);
  const versions:number[]=[];
  await page.route('**/api/workspace',route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{version:2,value:{pins:[],size:4,exchanges:['binance']}}});
    const body=route.request().postDataJSON();
    versions.push(body.expectedVersion);
    if(body.expectedVersion===1)return route.fulfill({status:409,json:{error:'Раскладка изменена'}});
    return route.fulfill({json:{version:3,value:body.value}});
  });
  await page.goto('/');
  const button=(name:string)=>page.getByRole('button',{name,exact:true}).first();
  await button('2×2').click();
  await expect(button('2×2')).toHaveAttribute('aria-pressed','true');
  await button('3×3').click();
  await expect(button('3×3')).toHaveAttribute('aria-pressed','true');
  expect(versions).toEqual([1,2]);
});

test('recovers a missed workspace read without another edit',async({page})=>{
  await setup(page);
  let reads=0;
  await page.route('**/api/workspace',route=>++reads===1?route.fulfill({status:503,json:{}}):
    route.fulfill({json:{version:2,value:{pins:[],size:4,exchanges:['binance']}}}));
  await page.goto('/');
  await expect(page.getByTestId('signal-card')).toBeVisible();
  await page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'kontur.workspaceVersion',newValue:'2'})));
  await expect(page.getByTestId('signal-card')).toHaveCount(0);
  expect(reads).toBe(2);
});

test('rapid unpin and resize preserve both edits and update the second tab',async({page})=>{
  const second=await page.context().newPage();
  const gate=Promise.withResolvers<void>();
  const writes:{expectedVersion:number;value:{size:number;pins:string[]}}[]=[];
  let latest={version:1,value:{pins:[instrumentId],size:9,exchanges:['binance']}};
  for(const tab of [second,page]){
    await setup(tab);
    await tab.route('**/api/workspace',async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:latest});
      const body=route.request().postDataJSON();
      writes.push(body);
      if(writes.length===1)await gate.promise;
      latest={version:body.expectedVersion+1,value:body.value};
      await route.fulfill({json:latest});
    });
    await tab.goto('/');
    await expect(tab.getByTestId('signal-card')).toBeVisible();
  }
  await page.getByRole('button',{name:'Открепить SOLUSDT',exact:true}).click();
  await expect.poll(()=>writes.length).toBe(1);
  const small=(tab:Page)=>tab.getByRole('button',{name:'2×2',exact:true}).first();
  await small(page).click();
  gate.resolve();
  await expect.poll(()=>writes.length).toBe(2);
  expect(writes[1]).toMatchObject({expectedVersion:2,value:{pins:[],size:4}});
  for(const tab of [page,second]){
    await expect(small(tab)).toHaveAttribute('aria-pressed','true');
    await expect(tab.getByTestId('signal-card')).toHaveCount(0);
  }
  await second.close();
});

test('blocked storage, keyboard selection beyond row 60 and filtering without remounting charts',async({page})=>{
  const {subscriptions,errors}=await setup(page);
  await page.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError');}}));
  await page.goto('/');
  await page.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const table=page.locator('.watch-table tbody tr');
  const more=page.getByRole('button',{name:/Показать ещё/});
  await expect(table).toHaveCount(60);
  await more.press('Enter');
  await expect(table.nth(60)).toBeFocused();
  await page.keyboard.press('Enter');
  const heading=page.locator('.watch-heading h1');
  await expect(heading).toContainText(rows[60].symbol);
  await table.nth(61).getByRole('button',{name:/Отметить/}).press('Space');
  await table.nth(61).getByRole('button',{name:/Копировать/}).press('Enter');
  await expect(heading).toContainText(rows[60].symbol);
  await more.click();
  await expect(table).toHaveCount(121);
  await table.last().press('Space');
  await expect(heading).toContainText(rows[120].symbol);
  await expect.poll(()=>subscriptions.at(-1)).toEqual([rows[120].id]);
  const count=subscriptions.length,plots=await page.locator('.watch-plots').elementHandle();
  const search=page.getByLabel('Поиск монеты');
  await search.fill('TEST000');
  await expect(table).toHaveCount(1);
  await search.fill('ZZZ');
  await expect(table).toHaveCount(0);
  await expect(heading).toContainText(rows[120].symbol);
  expect(await plots.evaluate(el=>el.isConnected)).toBe(true);
  expect(subscriptions).toHaveLength(count);
  expect(errors).toEqual([]);
});

test('watchlist retains turnover across sections and reload, including a cleared value',async({page})=>{
  await setup(page);
  await page.goto('/');
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  const open=()=>nav.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const settings=page.getByRole('button',{name:'Настройки списка наблюдения',exact:true});
  const volume=page.getByLabel('Объём 24 ч от, USDT');
  await open();
  await settings.click();
  await volume.fill('2500000');
  await page.keyboard.press('Escape');
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  await open();
  await settings.click();
  await expect(volume).toHaveValue('2500000');
  const second=await page.context().newPage();
  await setup(second);
  await second.goto('/');
  await second.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  await second.getByRole('button',{name:'Настройки списка наблюдения'}).click();
  const otherVolume=second.getByLabel('Объём 24 ч от, USDT');
  await expect(otherVolume).toHaveValue('2500000');
  await otherVolume.fill('3000000');
  await expect(volume).toHaveValue('3000000');
  await second.close();
  await page.reload();
  await open();
  await settings.click();
  await expect(volume).toHaveValue('3000000');
  await volume.clear();
  await page.reload();
  await open();
  await settings.click();
  await expect(volume).toHaveValue('');
});

test('typed ticker opens outside watchlist thresholds and stays selected after clearing search',async({page})=>{
  const {subscriptions}=await setup(page);
  await page.goto('/');
  await page.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  const watch=page.locator('.watchlist');
  const table=watch.locator('tbody tr');
  await expect(table).toHaveCount(60);
  await watch.getByRole('button',{name:'Настройки списка наблюдения'}).click();
  await watch.getByLabel('Объём 24 ч от, USDT').fill('2500000');
  await watch.getByLabel('NATR от, %').fill('20');
  await page.keyboard.press('Escape');
  await watch.getByRole('button',{name:'Избранное',exact:true}).click();
  await expect(table).toHaveCount(0);
  const search=watch.getByLabel('Поиск монеты');
  await search.fill('test1');
  await search.press('Enter');
  await expect(watch.locator('.watch-heading h1')).toContainText('TEST000USDT');
  await search.fill('test120');
  await expect(table).toHaveCount(1);
  await search.press('Enter');
  await expect.poll(()=>subscriptions.at(-1)).toEqual([rows[120].id]);
  await search.fill('test119usdt');
  await table.getByRole('button',{name:'Открыть TEST119USDT'}).click();
  await search.clear();
  await expect(table).toHaveCount(0);
  await expect(watch.locator('.watch-heading h1')).toContainText('TEST119USDT');
  await expect.poll(()=>subscriptions.at(-1)).toEqual([rows[119].id]);
});

test('hidden document pauses periodic requests and resumes each current view',async({page})=>{
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  await page.addInitScript(()=>localStorage.setItem('kontur.chartFrame','5m'));
  const {requests,errors}=await setup(page);
  await page.goto('/');
  await expect(page.getByTestId('signal-card')).toBeVisible();
  for(const [tab,paths] of [
    ['Скринер',['btc-guard','instrument-metrics','chart']],
    ['Список наблюдения',['watchlist','instrument-metrics','chart','chart-oi']],
    ['Сетка',['watchlist']],
    ['Листинги',['listings']],
  ] as const){
    if(tab!=='Скринер'){
      requests.length=0;
      await page.getByRole('navigation',{name:'Разделы'}).getByRole('button',{name:tab,exact:true}).click();
    }
    await expect.poll(()=>requests).toEqual(expect.arrayContaining([...paths]));
    await hide(page,true);
    await page.waitForTimeout(100);
    requests.length=0;
    await page.clock.fastForward(125000);
    await page.waitForTimeout(100);
    expect(requests).toEqual([]);
    await hide(page,false);
    await expect.poll(()=>requests).toEqual(expect.arrayContaining([...paths,'price-alerts','telegram']));
  }
  expect(errors).toEqual([]);
});

test('only new matching background signals produce opt-in silent system notifications',async({page})=>{
  const {sockets,errors}=await setup(page);
  await page.addInitScript(()=>{
    const notes:{title:string;silent:boolean}[]=[];
    Reflect.set(window,'notes',notes);
    Reflect.set(window,'Notification',class {
      static permission='default';
      static async requestPermission(){return this.permission='granted';}
      constructor(title:string,options:{silent:boolean}){notes.push({title,silent:options.silent});}
    });
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Уведомления',exact:true}).click();
  const toggle=page.getByRole('checkbox',{name:/Системные уведомления/});
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeChecked();
  await expect.poll(()=>sockets.length).toBe(1);
  const send=(seq:number,patch:Partial<Signal>={})=>sockets[0].send(JSON.stringify({type:'signal.created',signal:{...signal(seq),...patch}}));
  const notes=()=>page.evaluate(()=>Reflect.get(window,'notes'));
  sockets[0].send('{');
  sockets[0].send(JSON.stringify({type:'signal.created',signal:{seq:999}}));
  await hide(page,true);
  send(1);
  sockets[0].send(JSON.stringify({type:'feed.ready',cursor:1}));
  send(2,{instrumentId:'bybit:usdt-perp:SOLUSDT'});
  send(3);send(3);
  await expect.poll(notes).toEqual([{title:'SOLUSDT · Всплеск объёма',silent:true}]);
  await hide(page,false);
  send(4);
  await expect(page.locator('.signal-toast')).toHaveCount(2);
  await toggle.uncheck();
  await hide(page,true);
  send(5);
  await expect(page.locator('.signal-toast')).toHaveCount(3);
  expect(await notes()).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('session retry on 503 and logout on listings 401',async({page})=>{
  await setup(page);
  await page.route('**/api/session',route=>route.fulfill({status:503,json:{}}),{times:1});
  await page.route('**/api/listings?*',route=>route.fulfill({status:401,body:''}));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('проверить сессию');
  await expect(page.getByLabel('Пароль владельца')).toHaveCount(0);
  await page.getByRole('button',{name:'Повторить'}).click();
  await page.getByRole('button',{name:'Листинги',exact:true}).click();
  await expect(page.getByLabel('Пароль владельца')).toBeVisible();
});

test('socket reconnect delay grows across short connections, even when session check returns 503',async({page})=>{
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  const {sockets,subscriptions,errors}=await setup(page);
  await page.goto('/');
  await expect.poll(()=>sockets.length).toBe(1);
  await expect.poll(()=>subscriptions.length).toBeGreaterThan(0);
  let checked=false;
  await page.route('**/api/session',async route=>{
    await route.fulfill({status:503,json:{}});
    checked=true;
  });
  await sockets[0].close({code:1008});
  await expect.poll(()=>checked).toBe(true);
  expect(errors).toEqual([]);
  await expect(page.getByText('Связь прервана')).toBeVisible();
  await page.waitForTimeout(150);
  await page.clock.fastForward(1500);
  await expect.poll(()=>sockets.length).toBe(2);
  await expect(page.getByText('Синхронизация',{exact:true})).toBeVisible();
  await sockets[1].send(JSON.stringify({type:'feed.ready',cursor:0}));
  await expect(page.getByText('В эфире')).toBeVisible();
  await sockets[1].close();
  await expect(page.getByText('Связь прервана')).toBeVisible();
  await page.clock.fastForward(2999);
  await page.waitForTimeout(100);
  expect(sockets).toHaveLength(2);
  await page.clock.fastForward(1);
  await expect.poll(()=>sockets.length).toBe(3);
});

test('favorites require explicit inactive status, even without AbortSignal.any',async({page})=>{
  const {errors}=await setup(page);
  const inactive='binance:usdt-perp:OLDUSDT',unknown='binance:usdt-perp:NEWUSDT',other='bybit:usdt-perp:OLDUSDT';
  const keep=[rows[0].id,unknown,other,instrumentId];
  await page.addInitScript(favorites=>{
    Reflect.deleteProperty(AbortSignal,'any');
    localStorage.setItem('kontur.watch.favorites',JSON.stringify(favorites));
  },[...keep,inactive]);
  const checked=new Set<string>();
  await page.route('**/api/watchlist/instrument?*',async route=>{
    const id=new URL(route.request().url()).searchParams.get('instrumentId')!;
    checked.add(id);
    if(id===instrumentId)return route.fulfill({status:503,json:{}});
    if(id===inactive)await page.evaluate(newId=>{
      const key='kontur.watch.favorites';
      localStorage.setItem(key,JSON.stringify([...JSON.parse(localStorage.getItem(key)!),newId]));
    },rows[1].id);
    return route.fulfill({json:{id,status:id===inactive?'inactive':'unknown'}});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('kontur.watch.favorites')!))).toEqual([...keep,rows[1].id]);
  expect(checked).toEqual(new Set([inactive,unknown,instrumentId]));
  expect(errors).toEqual([]);
});

test('settings preserve a draft on cancel and replace it only after confirmation',async({page})=>{
  await setup(page);
  let reads=0;
  await page.route('**/api/settings',route=>{
    reads++;
    return route.fulfill({json:{version:2,effectiveAt:0,value:{...profile,volume:{...profile.volume,method:'mean'}}}});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Сигналы',exact:true}).click();
  const method=page.getByRole('combobox',{name:'База',exact:true});
  await method.selectOption('mean');
  const replace=async(name:string,accept:boolean)=>{
    page.once('dialog',dialog=>accept?dialog.accept():dialog.dismiss());
    await page.getByRole('button',{name,exact:true}).click();
  };
  await replace('Обновить из БД',false);
  await replace('Стартовый профиль',false);
  await expect(method).toHaveValue('mean');
  expect(reads).toBe(0);
  await replace('Стартовый профиль',true);
  await expect(method).toHaveValue('median');
  await replace('Обновить из БД',true);
  await expect(method).toHaveValue('mean');
  expect(reads).toBe(1);
});

test('listing review, manual create, versioned edit and dismissal use the owner CSRF token',async({page})=>{
  await setup(page);
  const article={id:'a'.repeat(32),exchange:'binance',title:'New futures contract',publishTime:Date.UTC(2026,10,26,13,12,1,123),
    url:'https://www.binance.com/en/support/announcement/detail/'+'a'.repeat(32),reason:'Уточните время',events:[]};
  const other={...article,id:'gate:123',exchange:'gate',title:'Gate launch',url:'https://www.gate.com/announcements/article/123'};
  const reviews=[article,other];
  const saved:Record<string,unknown>[]=[];
  const id='6e2ea215-4788-48df-a7fe-3953bb172d71';
  let conflict=true;
  await page.route('**/api/listings**',route=>{
    const request=route.request(),method=request.method();
    if(method==='GET')return route.fulfill({json:{upcoming:saved,archive:[],reviews}});
    expect(request.headers()['x-csrf-token']).toBe('test');
    const path=decodeURIComponent(new URL(request.url()).pathname);
    if(path==='/api/listings/reviews/gate:123/dismiss'){
      expect(method).toBe('POST');reviews.pop();return route.fulfill({json:{ok:true}});
    }
    const input=request.postDataJSON();
    expect(input.publishTime).toBe(article.publishTime);
    expect(input.startsAt).toBe(Date.UTC(2026,10,27,9,30));
    expect(input.depositsAt).toBeNull();
    if(method==='POST'){
      expect(path).toBe('/api/listings');expect(input.version).toBeUndefined();reviews.shift();
    }else{
      expect(path).toBe('/api/listings/'+id);
      expect(method).toBe('PATCH');expect(input.version).toBe(1);
      if(conflict){conflict=false;return route.fulfill({status:409,json:{error:'Версия изменилась'}});}
    }
    saved[0]={...input,id,version:(input.version??0)+1};
    return route.fulfill({json:saved[0]});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Настройки'});
  const click=(name:string)=>dialog.getByRole('button',{name,exact:true}).click();
  await click('Листинги');
  await expect(dialog.getByText('На проверку · 2')).toBeVisible();
  await dialog.getByRole('button',{name:'Создать из анонса'}).first().click();
  await expect(dialog.getByLabel('Официальная ссылка')).toHaveValue(article.url);
  await dialog.getByLabel('Торговая пара').fill('NEWUSDT');
  await dialog.getByLabel('Рынок').selectOption('perpetual');
  await dialog.getByLabel('Старт торгов, МСК').fill('2026-11-27T12:30');
  await click('Сохранить листинг');
  await dialog.getByRole('button',{name:/NEWUSDT/}).click();
  await dialog.getByLabel('Торговая пара').fill('EDITUSDT');
  await click('Сохранить листинг');
  await expect(dialog.getByRole('alert')).toHaveText('Версия изменилась');
  await expect(dialog.getByLabel('Торговая пара')).toHaveValue('EDITUSDT');
  await click('Сохранить листинг');
  await expect(dialog.getByRole('button',{name:/EDITUSDT/})).toBeVisible();
  page.once('dialog',d=>d.accept());
  await click('Закрыть проверку');
  await expect(dialog.getByText('На проверку · 0')).toBeVisible();
});

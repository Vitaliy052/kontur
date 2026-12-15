import {expect,test} from '@playwright/test';
import type {WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Chart,Signal} from '../../packages/contracts/src/wire.ts';

const at=Date.now();
const chart=(id:string):Chart=>({instrumentId:id,bars:[],signals:[],oi:[],liq:[],status:'Наблюдение',history:{nextBefore:null}});
const signal=(symbol:string,seq:number):Signal=>({id:String(seq),seq,instrumentId:'binance:usdt-perp:'+symbol,
  ruleId:'volume',episodeKey:String(seq),marketAt:at,receivedAt:at,createdAt:at,settingsVersion:1,
  evidence:{multiple:'4',turnover:'500000'},previousAt:null,count24h:1});

test('previews alert choices and restarts the fading highlight on fresh signals',async({page})=>{
  await page.addInitScript(()=>{
    let played=0;
    let firstNote=0;
    let lastNote=0;
    const start=OscillatorNode.prototype.start;
    const stop=OscillatorNode.prototype.stop;
    OscillatorNode.prototype.start=function(when=0){
      if(!played) firstNote=when;
      played++;
      start.call(this,when);
    };
    OscillatorNode.prototype.stop=function(when=0){lastNote=Math.max(lastNote,when);stop.call(this,when);};
    Object.defineProperty(window,'testNotesPlayed',{get:()=>played});
    Object.defineProperty(window,'testSoundDuration',{get:()=>lastNote-firstNote});
  });
  let socket:WebSocketRoute|undefined;
  let listening=false;
  await page.routeWebSocket('**/ws',ws=>{
    socket=ws;
    ws.onMessage(raw=>{if(JSON.parse(String(raw)).type==='feed.subscribe') listening=true;});
  });
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname) {
      case '/api/session': return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap': return route.fulfill({json:{cursor:1,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},sources:{},signals:[signal('SOLUSDT',1)]}});
      case '/api/chart':return route.fulfill({json:chart(url.searchParams.get('instrumentId')!)});
      default: return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await expect.poll(()=>listening).toBe(true);
  const played=()=>page.evaluate(()=>Reflect.get(window,'testNotesPlayed') as number);
  const card=(symbol:string)=>page.getByTestId('signal-card').filter({hasText:symbol});
  await expect(card('SOLUSDT')).toBeVisible();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Уведомления',exact:true}).click();
  await page.getByRole('radio',{name:'Сирень',exact:true}).check();
  const preview=page.locator('.signal-color-preview[data-signal-color="lilac"]');
  await expect(preview).toHaveCSS('animation-name','signal-border-pulse');
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect(preview).toHaveCSS('animation-name','none');
  await page.emulateMedia({reducedMotion:'no-preference'});
  const sound=page.getByLabel('Звуковой сигнал');
  await expect(sound.locator('option')).toHaveCount(11);
  await sound.selectOption('rising');
  await page.getByRole('button',{name:'Прослушать',exact:true}).click();
  await expect.poll(played).toBe(3);
  expect(await page.evaluate(()=>Reflect.get(window,'testSoundDuration'))).toBeGreaterThan(.5);
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  socket!.send(JSON.stringify({type:'signal.created',signal:signal('ETHUSDT',2)}));
  await expect(card('ETHUSDT')).toBeVisible();
  await expect(card('ETHUSDT')).not.toHaveAttribute('data-signal-color',/./);
  expect(await played()).toBe(3);

  socket!.send(JSON.stringify({type:'feed.ready',cursor:2}));
  socket!.send(JSON.stringify({type:'signal.created',signal:signal('SOLUSDT',3)}));
  await expect(card('SOLUSDT')).toHaveAttribute('data-signal-color','lilac');
  await expect.poll(played).toBe(6);
  const solCard=await card('SOLUSDT').elementHandle();
  const ring=card('SOLUSDT').locator('.signal-alert-ring');
  const firstRing=await ring.elementHandle();
  expect(await ring.evaluate(element=>{
    const animation=element.getAnimations()[0];
    const currentTime=animation.currentTime;
    const opacityAt=(fraction:number)=>{
      animation.currentTime=Number(animation.effect!.getTiming().duration)*fraction;
      return Number(getComputedStyle(element).opacity);
    };
    const fading=[opacityAt(.75),opacityAt(.9),opacityAt(.99)];
    animation.currentTime=currentTime;
    return fading[0]>fading[1]&&fading[1]>fading[2]&&fading[2]<.05;
  })).toBe(true);

  socket!.send(JSON.stringify({type:'signal.created',signal:signal('SOLUSDT',4)}));
  await expect.poll(()=>firstRing.evaluate(element=>element.isConnected)).toBe(false);
  expect(await solCard.evaluate(element=>element.isConnected)).toBe(true);
  await expect(ring).toHaveCSS('animation-name','signal-card-highlight');
  socket!.send(JSON.stringify({type:'signal.created',signal:signal('BTCUSDT',5)}));
  await expect(card('BTCUSDT')).toHaveAttribute('data-signal-color','lilac');
  await expect(card('SOLUSDT')).not.toHaveAttribute('data-signal-color',/./,{timeout:8500});

  await page.reload();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Уведомления',exact:true}).click();
  await expect(page.getByRole('radio',{name:'Сирень',exact:true})).toBeChecked();
  await expect(page.getByLabel('Звуковой сигнал')).toHaveValue('rising');
});

for(const preference of [{sound:'off',volume:1},{sound:'bell',volume:0}])test(`respects silence ${preference.sound}/${preference.volume} on every other tab and opens the whole toast`,async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(preference=>{
    localStorage.setItem('kontur.signalAlerts',JSON.stringify({...preference,color:'mint'}));
    let played=0;
    const start=OscillatorNode.prototype.start;
    OscillatorNode.prototype.start=function(when=0){played++;start.call(this,when);};
    Object.defineProperty(window,'testNotesPlayed',{get:()=>played});
  },preference);
  let socket:WebSocketRoute|undefined;
  await page.routeWebSocket('**/ws',ws=>{
    socket=ws;
    ws.onMessage(raw=>{if(JSON.parse(String(raw)).type==='feed.subscribe')
      ws.send(JSON.stringify({type:'feed.ready',cursor:1}));});
  });
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:1,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},sources:{},signals:[signal('SOLUSDT',1)]}});
      case '/api/listings':return route.fulfill({json:{upcoming:[],archive:[],hasMoreArchive:false,reviews:[],
        binance:{state:'available',lastSuccessAt:at,lastAttemptAt:at},bybit:{state:'available',lastSuccessAt:at,lastAttemptAt:at}}});
      case '/api/chart':return route.fulfill({json:chart(url.searchParams.get('instrumentId')!)});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  const nav=page.getByRole('navigation',{name:'Разделы'});
  const toasts=page.locator('.signal-toast');
  let seq=1;
  const send=()=>socket!.send(JSON.stringify({type:'signal.created',signal:signal('ETHUSDT',++seq)}));
  for(const name of ['Листинги','Список наблюдения','Сетка','Настройки']){
    const surface=name==='Настройки'?page:nav;
    await surface.getByRole('button',{name,exact:true}).click();
    const before=await page.evaluate(()=>Reflect.get(window,'testNotesPlayed') as number);
    send();
    await expect(toasts).toHaveCount(1);
    await expect(toasts).toContainText('ETHUSDT');
    await expect(toasts).toContainText('Всплеск объёма');
    await expect(toasts).toHaveAttribute('data-signal-color','mint');
    if(name==='Настройки') {
      await expect(toasts).toHaveCSS('transform','matrix(1, 0, 0, 1, 0, 0)');
      await page.screenshot({path:'test-results/signal-toast.png'});
    }
    expect(await page.evaluate(()=>Reflect.get(window,'testNotesPlayed') as number)).toBe(before);
    await toasts.click({position:{x:6,y:6}});
    await expect(nav.getByRole('button',{name:'Скринер',exact:true})).toHaveAttribute('aria-current','page');
    await expect(toasts).toHaveCount(0);
    send();
    await expect(page.getByTestId('signal-card').filter({hasText:'ETHUSDT'})).toBeVisible();
    await expect(toasts).toHaveCount(0);
    // Let the sound finish before the next independently arriving signal.
    await page.waitForTimeout(650);
  }
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  for(let i=0;i<5;i++)send();
  await expect(toasts).toHaveCount(3);
  await expect(toasts).toHaveCount(0,{timeout:10_000});
  expect(errors).toEqual([]);
});

test('background alerts respect rules and exchange without replaying old or duplicate signals',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('kontur.hiddenRules','volume'));
  let socket:WebSocketRoute|undefined;
  let listening=false;
  await page.routeWebSocket('**/ws',ws=>{
    socket=ws;
    ws.onMessage(raw=>{if(JSON.parse(String(raw)).type==='feed.subscribe')listening=true;});
  });
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/api/session')return route.fulfill({json:{csrf:'test'}});
    if(url.pathname==='/api/bootstrap')return route.fulfill({json:{cursor:1,settings:{version:1,effectiveAt:at,value:profile},
      workspace:{version:1,value:{pins:[],size:9,exchanges:['binance']}},sources:{},signals:[signal('SOLUSDT',1)]}});
    if(url.pathname==='/api/chart')return route.fulfill({json:chart(url.searchParams.get('instrumentId')!)});
    return route.fulfill({json:[]});
  });
  await page.goto('/');
  await expect.poll(()=>listening).toBe(true);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  const toasts=page.locator('.signal-toast');
  const send=(s:Signal)=>socket!.send(JSON.stringify({type:'signal.created',signal:s}));
  send({...signal('REPLAYUSDT',2),ruleId:'price_fast'});
  socket!.send(JSON.stringify({type:'feed.ready',cursor:2}));
  send(signal('HIDDENUSDT',3));
  send({...signal('OTHERUSDT',4),instrumentId:'bybit:usdt-perp:OTHERUSDT',ruleId:'price_fast'});
  send({...signal('LIVEUSDT',5),ruleId:'price_fast'});
  await expect(toasts).toHaveCount(1);
  await expect(toasts).toContainText('LIVEUSDT');
  await expect(toasts).toContainText('Быстрый рост');
  send({...signal('LIVEUSDT',5),ruleId:'price_fast'});
  await expect(toasts).toHaveCount(1);
  await toasts.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button',{name:'Скринер',exact:true})).toHaveAttribute('aria-current','page');
  await expect(toasts).toHaveCount(0);
});

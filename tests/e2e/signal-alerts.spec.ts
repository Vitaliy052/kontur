import {expect,test} from '@playwright/test';
import type {WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';

const at=Date.now();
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
  await expect(sound.locator('option')).toHaveCount(7);
  await sound.selectOption('rising');
  await page.getByRole('button',{name:'Прослушать',exact:true}).click();
  await expect.poll(played).toBe(3);
  expect(await page.evaluate(()=>Reflect.get(window,'testSoundDuration'))).toBeGreaterThan(.5);
  await page.getByRole('button',{name:'Скринер',exact:true}).click();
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

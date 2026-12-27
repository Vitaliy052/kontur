import {test,expect} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {settingsSchema} from '../../packages/contracts/src/settings.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

test('background density bursts drain in order and skip vanished levels',async({page})=>{
  await page.addInitScript(()=>{
    localStorage.setItem('kontur.signalAlerts',JSON.stringify({desktop:true,muted:true}));
    const tags:string[]=[];
    Reflect.set(window,'tags',tags);
    Reflect.set(window,'Notification',class{
      static permission='granted';
      constructor(_title:string,options:{tag:string}){tags.push(options.tag);}
      close(){}
    });
  });
  const workspace={version:1,value:{pins:[],size:9,exchanges:['binance']}};
  const settings={version:1,value:profile,effectiveAt:0};
  let ids:number[]=[1],burstReads=0;
  const next=Promise.withResolvers<void>();
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',async route=>{
    if(ids.length>1&&new URL(route.request().url()).pathname==='/api/densities'&&++burstReads>1)await next.promise;
    const levels=ids.map(id=>({id:String(id),price:id,side:'ask',score:id,amount:200000,instrument:'binance:usdt-perp:INITUSDT'}));
    const data:Record<string,unknown>={session:{csrf:'test'},bootstrap:{workspace,settings,sources:{},signals:[],cursor:0},
      densities:{state:'live',levels,hidden:[],asOf:Date.now()}};
    return route.fulfill({json:data[new URL(route.request().url()).pathname.slice(5)]??[]});
  });
  await page.goto('/');
  await expect(page.locator('.density-count')).toHaveText('1');
  await page.evaluate(()=>Object.defineProperty(document,'hidden',{value:true,configurable:true}));
  const tags=()=>page.evaluate(()=>Reflect.get(window,'tags'));
  ids=[1,2,3,4,5,6,7,8];
  try{
    await expect.poll(tags).toEqual(['density-8','density-7','density-6']);
    ids=[1,2,4,5,6,7,8,9];
  }finally{next.resolve();}
  await expect.poll(tags).toEqual(['density-8','density-7','density-6','density-5','density-4','density-2','density-9']);
});

test('Binance density board, settings, overlays and removed levels',async({page})=>{
  test.setTimeout(60000);
  await page.addInitScript(()=>{
    const start=OscillatorNode.prototype.start;
    OscillatorNode.prototype.start=function(when){
      this.disconnect();
      document.documentElement.dataset.tones=(document.documentElement.dataset.tones??'')+this.frequency.value+',';
      start.call(this,when);
    };
  });
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  const now=Date.now(),instrument='binance:usdt-perp:INITUSDT';
  const base={instrument,score:72,threshold:200000,amount:320000,side:'ask',price:101.4,flow:600000,demoted:false,ratio:26.6,
    count:1,refills:0,since:now-900000,distance:1.4,id:'sell'};
  let levels=[base,{...base,id:'buy',score:85,side:'bid',price:99.1,distance:.9,amount:215000,refills:2}];
  let far=[{...base,id:'sky',instrument:'binance:usdt-perp:SKYAIUSDT',price:102.3,distance:1.2,reach:{maxDistance:.25,rangePct:.2,natr5m:.3},reason:'distance'}];
  let remembered=false,failure=0,reconnecting=false;
  let settings={version:1,value:profile,effectiveAt:now};
  const workspace={version:1,value:{pins:[instrument],size:9,exchanges:['binance','bybit']}};
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    if(JSON.parse(String(raw)).type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
  }));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url()),frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
    if(url.pathname==='/api/densities'&&failure){
      if(failure===1)return route.abort('connectionrefused');
      return route.fulfill({status:503,json:{error:'Unavailable'}});
    }
    if(url.pathname==='/api/settings'&&route.request().method()==='PUT'){
      const body=route.request().postDataJSON();
      settings={version:settings.version+1,value:settingsSchema.parse(body.value),effectiveAt:Date.now()};
    }
    const bars=Array.from({length:110},(_,i)=>{
      const v=100+Math.cos(i*.21)*.7;
      return {openAt:frameBucket(now,frame)-(109-i)*frameMs(frame),open:v.toFixed(3),high:(v+.3).toFixed(3),
        low:(v-.3).toFixed(3),close:(v+Math.cos(i)*.15).toFixed(3),turnover:'12000',revision:0,quality:'complete',final:true};
    });
    const data:Record<string,unknown>={session:{csrf:'test'},settings,workspace,bootstrap:{settings,workspace,signals:[],sources:{},cursor:0},
      densities:{state:reconnecting?'reconnecting':'live',asOf:Date.now(),total:35,checked:34,ranked:1,ready:reconnecting?[]:['INITUSDT'],selected:['INITUSDT'],levels,hidden:[{...base,id:'mirrored',price:102,reason:remembered?'mirrorMemory':'mirror',memoryLeftSec:42},...far],shallow:[],missingPins:[]},
      chart:{bars,instrumentId:url.searchParams.get('instrumentId')??instrument,signals:[],oi:[],liq:[],tickSize:'0.001',history:{nextBefore:null,asOf:now}}};
    return route.fulfill({json:data[url.pathname.slice(5)]??[]});
  });
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  await page.goto('/');
  await nav.getByRole('button',{name:'Плотности'}).click();
  const badge=nav.locator('.density-count'),toast=page.locator('.density-toast');
  await expect(badge).toHaveText('2');
  await expect(toast).toHaveCount(0);
  const board=page.locator('.density'),surface=board.locator('.chart-surface');
  await expect(board).toContainText('Стаканы 1 / 150 · Выбрано 1');
  await expect(surface).toHaveAttribute('data-density-count','2');
  await expect(board.locator('.density-main footer')).toContainText('Покупка');
  await expect(board.locator('.density-score').first()).toHaveText('85');
  await board.getByText('Скрыто фильтрами · 2').click();
  reconnecting=true;
  await expect(board).toContainText('Синхронизирую стаканы Binance');
  await expect(board).toContainText('Стаканы 0 / 150 · Выбрано 1');
  await expect(board).toContainText('Ожидают данных · 1');
  await expect(board.getByLabel('Последние данные')).toContainText('сигналы приостановлены');
  await expect(badge).toHaveCount(0);
  await expect(surface).not.toHaveAttribute('data-density-count','2');
  reconnecting=false;
  await expect(badge).toHaveText('2');
  await expect(toast).toHaveCount(0);
  await expect(board.locator('.density-hidden')).toContainText('Зеркальная пара');
  remembered=true;
  await expect(board.locator('.density-hidden')).toContainText('Память ММ · 42 с');
  await expect(badge).toHaveText('2');
  await expect(toast).toHaveCount(0);
  await expect(board.locator('.density-hidden')).toContainText('Далеко · 1.200% > 0.250%');
  await board.getByText('Скрыто фильтрами · 2').click();
  failure=1;
  await expect(board).toContainText('Сервер Скринера не ответил');
  await expect(badge).toHaveCount(0);
  await expect(board.getByLabel("Последние данные")).toContainText("сигналы приостановлены");
  await expect(surface).not.toHaveAttribute('data-density-count','2');
  failure=503;
  await expect(board).toContainText('HTTP 503');
  failure=0;
  await expect(badge).toHaveText('2');
  await expect(surface).toHaveAttribute('data-density-count','2');
  await expect(toast).toHaveCount(0);
  await board.getByRole('button',{name:'Продажа',exact:true}).click();
  await expect(board.locator('.density-entry')).toHaveCount(1);
  await expect(board.locator('.density-main footer')).toContainText('Продажа');
  await board.getByRole('button',{name:'Все',exact:true}).click();
  await board.getByRole('button',{name:'USDT',exact:true}).click();
  await expect(board.locator('.density-entry').first()).toContainText('320K');
  await board.locator('.density-entry').first().getByRole('button',{name:/Отметить/}).click();
  await board.getByRole('button',{name:'Избранное',exact:true}).click();
  await expect(board.locator('.density-entry')).toHaveCount(2);
  for(const width of [1280,380]){
    await page.setViewportSize({width,height:800});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:'output/densities-'+width+'.png'});
  }
  await page.setViewportSize({width:1280,height:800});
  await board.getByRole('button',{name:'Несколько ТФ'}).click();
  await expect(board.locator('[data-density-count="2"]')).toHaveCount(4);
  await board.getByRole('button',{name:'Один график',exact:true}).first().click();
  await board.getByRole('button',{name:/Автопорог/}).click();
  const dialog=page.getByRole('dialog',{name:'Настройки'});
  await expect(dialog.getByLabel('Лимит монет')).toHaveValue('150');
  await dialog.getByLabel('Лимит монет').fill('200');
  const adaptive=dialog.getByLabel('Учитывать движение цены каждой монеты');
  await expect(adaptive).toBeChecked();
  const cap=dialog.getByLabel('Максимум для показа, %');
  await adaptive.uncheck();
  await expect(cap).toBeDisabled();
  await adaptive.check();
  await cap.fill('1.2');
  await dialog.getByLabel('Множитель NATR 5м').fill('1.1');
  await dialog.getByLabel('Период движения, мин').fill('3');
  await dialog.getByLabel('Множитель размаха цены').fill('1.4');
  await dialog.getByLabel('Агрегированных сделок за минуту от').fill('8');
  await dialog.getByLabel('Показывать сигнал, с').fill('15');
  await dialog.getByLabel('Закрепить вне отбора').fill('BTC, INIT, ETHUSDT, SKYAI');
  await dialog.getByLabel('Закрепить вне отбора').blur();
  await expect(dialog.getByLabel('Закрепить вне отбора')).toHaveValue('INITUSDT,SKYAIUSDT');
  await expect(dialog.getByLabel('Нижний порог, USDT')).toHaveValue('150000');
  await expect(dialog.getByLabel('Нижний порог, USDT')).toHaveAttribute('min','150000');
  await dialog.getByLabel('Минимум баллов из 100').fill('65');
  await dialog.getByLabel('Уровней на монету').fill('2');
  await dialog.getByText('Как начислять баллы').click();
  await dialog.getByLabel('Вес возраста').fill('25');
  const memory=dialog.getByLabel('Память зеркальных пар, с');
  await expect(memory).toHaveValue('60');
  await memory.fill('90');
  await dialog.getByLabel('Зеркальные покупки и продажи').uncheck();
  await expect(memory).toBeDisabled();
  await dialog.getByLabel('Допуск по шагу цен').fill('17');
  await dialog.getByLabel('Перестановок от').fill('3');
  await dialog.getByRole('button',{name:'Фиксированный'}).click();
  await expect(dialog.getByLabel('Минимальная сумма, USDT')).toHaveValue('150000');
  await dialog.getByLabel('Минимальная сумма, USDT').fill('149999');
  await dialog.getByRole('button',{name:'Сохранить настройки'}).click();
  expect(settings.version).toBe(1);
  await dialog.getByLabel('Минимальная сумма, USDT').fill('175000');
  await dialog.getByLabel('Линий на сторону').fill('1');
  await dialog.getByLabel('Глубина на сторону').selectOption('1000');
  await dialog.getByLabel('Звук в открытом Скринере').check();
  await dialog.getByRole('button',{name:'Сохранить настройки'}).click();
  await expect(dialog).toContainText('Сохранена версия 2');
  expect(settings.value.density).toMatchObject({adaptiveDistance:true,distanceCap:1.2,rangeMinutes:3,natrMultiple:1.1,rangeMultiple:1.4,pins:['INITUSDT','SKYAIUSDT'],scope:'wide',minuteTrades:8,limit:200,arrivalSec:15,mode:'fixed',fixed:175000,minScore:65,perCoin:2,ageWeight:25,mirror:false,mirrorMemorySec:90,stepTolerance:17,moveCount:3,lines:1,depth:1000,sound:true});
  await page.keyboard.press('Escape');
  await page.reload();
  await nav.getByRole('button',{name:'Плотности'}).click();
  await expect(board).toContainText('От 175K');
  await board.getByRole('button',{name:/От 175K/}).click();
  await expect(memory).toHaveValue('90');
  await page.keyboard.press('Escape');
  await expect(surface).toHaveAttribute('data-density-count','2');
  await board.getByRole('button',{name:'Развернуть график',exact:true}).click();
  await expect(page.locator('.inspector [data-density-count="2"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await board.getByRole('button',{name:/До цены/}).click();
  const tones=()=>page.locator('html').getAttribute('data-tones');
  expect(await tones()).toBeNull();
  levels[0].distance=.25;
  await expect.poll(tones).toBe('660,880,');
  levels[0].distance=.2;
  await expect(board.locator('.density-entry')).toContainText(['+0.20%','−0.90%']);
  levels[0].distance=.8;
  await expect(board.locator('.density-entry').first()).toContainText('+0.80%');
  levels[0].distance=.1;
  await expect(board.locator('.density-entry').first()).toContainText('+0.10%');
  expect(await tones()).toBe('660,880,');
  levels=[];
  await expect(board.locator('.density-entry')).toHaveCount(0);
  await expect(surface).not.toHaveAttribute('data-density-count','2');
  await expect(badge).toHaveCount(0);
  await nav.getByRole('button',{name:'Скринер',exact:true}).click();
  await expect(toast).toHaveCount(0);
  const outside=far;
  far=[];
  levels=[{...base,id:'sky',instrument:'binance:usdt-perp:SKYAIUSDT',price:102.3,distance:.2}];
  await expect(badge).toHaveText('1');
  await expect(toast).toContainText('SKYAIUSDT');
  await toast.click();
  await expect(board.locator('.density-main header')).toContainText('SKYAIUSDT');
  await expect(board.locator('.density-main footer')).toContainText('Продажа · 102.3');
  await expect(surface).toHaveAttribute('data-density-count','1');
  levels[0].amount=450000;
  await expect(board.locator('.density-entry')).toContainText('450K');
  await expect(toast).toHaveCount(0);
  // Moving across the reach boundary again must not duplicate the arrival alert.
  const inside=levels;
  levels=[];far=outside;
  await expect(badge).toHaveCount(0);
  await expect(toast).toHaveCount(0);
  levels=inside;far=[];
  await expect(badge).toHaveText('1');
  await expect(toast).toHaveCount(0);
  await board.getByRole('button',{name:'Покупка',exact:true}).click();
  levels.push({...base,id:'other',price:102.4});
  await expect(badge).toHaveText('2');
  await expect(toast).toContainText('INITUSDT');
  await toast.click();
  await expect(board.locator('.density-main footer')).toContainText('Продажа · 102.4');
  await expect(board.locator('.density-entry[data-current=true]')).toContainText('INIT');
  // A fourth live arrival must wait for a visible slot, not disappear.
  levels=[0,1,2,3].map(i=>({...base,id:'batch'+i,score:80+i,price:105+i}));
  await expect(toast).toHaveCount(3);
  await expect(toast.first()).toContainText('108');
  failure=503;
  await expect(board).toContainText('HTTP 503');
  await expect(toast).toHaveCount(0);
  failure=0;
  await expect(toast).toHaveCount(3);
  await expect(toast.first()).toContainText('108');
  await toast.first().click();
  await expect(toast.last()).toContainText('105');
  levels=[];
  await expect(toast).toHaveCount(0);
  expect(errors).toEqual([]);
});

import {expect,test,type Page,type WebSocketRoute} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

const at=Date.now(),ids=Array.from({length:27},(_,i)=>`binance:usdt-perp:COIN${i}USDT`);
async function fixture(page:Page){
  let feed:WebSocketRoute;
  const bars=(frame:ChartFrame)=>Array.from({length:100},(_,i)=>({openAt:frameBucket(at,frame)-(99-i)*frameMs(frame),open:'100',high:'104',low:'99',close:i%2?'101':'102',turnover:'2000',final:true,quality:'complete',revision:0}));
  const chart=(id:string,frame:ChartFrame)=>({instrumentId:id,bars:bars(frame),signals:[],oi:[],liq:[],status:'Наблюдение',history:{nextBefore:null,asOf:at}});
  let workspace={version:1,value:{pins:ids.slice(0,9),size:9,exchanges:['binance'],marketExchanges:['binance']}};
  await page.routeWebSocket('**/ws',socket=>{feed=socket;socket.onMessage(raw=>{
    const m=JSON.parse(String(raw));
    if(m.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
    if(m.type==='chart.subscribe')for(const id of m.ids)socket.send(JSON.stringify({type:'chart.snapshot',generation:m.generation,chart:chart(id,'3m')}));
  });});
  await page.route('**/api/**',route=>{
    const u=new URL(route.request().url());
    switch(u.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'viewport'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,workspace,settings:{version:1,effectiveAt:at,value:profile},sources:{},signals:ids.slice(0,9).map((instrumentId,i)=>({instrumentId,id:'s'+i,seq:i+1,ruleId:'volume',episodeKey:'t',settingsVersion:1,marketAt:at,createdAt:at,receivedAt:at,count24h:1,previousAt:null,evidence:{turnover:'100000',multiple:'4'}}))}});
      case '/api/workspace':workspace={version:workspace.version+1,value:route.request().postDataJSON().value};return route.fulfill({json:workspace});
      case '/api/watchlist':return route.fulfill({json:ids.map((id,i)=>({id,exchange:'binance',symbol:id.split(':')[2],priceChange24h:30-i,volatility24h:40-i,natr5m:2,turnover24h:'55000000',trades24h:15000}))});
      case '/api/chart':return route.fulfill({json:chart(u.searchParams.get('instrumentId')!,u.searchParams.get('frame') as ChartFrame??'3m')});
      case '/api/price-alerts':return route.fulfill({json:{alerts:[],events:[],cursor:0}});
      case '/api/telegram':return route.fulfill({json:{configured:false,connected:false,pending:0,failed:0}});
      case '/api/btc-guard':return route.fulfill({json:{config:{enabled:true,percent:'1',windowSec:60,pauseSec:180},exchanges:{binance:{state:'ready',changePercent:.12,pausedUntil:null,suppressed:0,updatedAt:at},bybit:{state:'ready',changePercent:-.08,pausedUntil:null,suppressed:0,updatedAt:at}}}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  return {signal:(seq=100)=>feed!.send(JSON.stringify({type:'signal.created',signal:{instrumentId:ids[0],id:'new-signal'+seq,seq,ruleId:'volume',episodeKey:'t',settingsVersion:1,marketAt:at,createdAt:at,receivedAt:at,count24h:2,previousAt:at-1000,evidence:{turnover:'100000',multiple:'4'}}}))};
}
test('toolbar mute preserves the chosen sound and persists without muting price levels',async({page})=>{
  await page.addInitScript(()=>{
    localStorage.setItem('kontur.signalAlerts',localStorage.getItem('kontur.signalAlerts')??JSON.stringify({sound:'single',volume:.7,color:'amber'}));
    let played=0;const start=OscillatorNode.prototype.start;
    OscillatorNode.prototype.start=function(when=0){played++;start.call(this,when);};
    Object.defineProperty(window,'signalNotes',{get:()=>played});
  });
  let feed=await fixture(page);
  await page.getByRole('button',{name:'Выключить звук скринера',exact:true}).click();
  await expect(page.getByRole('button',{name:'Включить звук скринера',exact:true})).toHaveAttribute('aria-pressed','true');
  feed.signal();await page.waitForTimeout(800);
  expect(await page.evaluate(()=>Reflect.get(window,'signalNotes'))).toBe(0);
  const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('kontur.signalAlerts')!));
  expect(await saved()).toMatchObject({sound:'single',volume:.7,muted:true});
  await page.reload();await expect(page.getByRole('button',{name:'Включить звук скринера',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Уведомления',exact:true}).click();
  await expect(page.getByLabel('Звук ценового уровня')).not.toHaveValue('off');
  await expect(page.getByLabel('Звуковой сигнал')).toHaveValue('single');
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.getByRole('button',{name:'Включить звук скринера',exact:true}).click();
  feed.signal(101);await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'signalNotes'))).toBe(1);
});
async function fits(page:Page,selector:string){
  const cards=page.locator(selector);
  await expect(cards.first().locator('.chart canvas').first()).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>({height:document.documentElement.scrollHeight,width:document.documentElement.scrollWidth})))
    .toEqual({height:page.viewportSize()!.height,width:page.viewportSize()!.width});
  // ResizeObserver may change page capacity while assertions run; inspect one atomic DOM snapshot.
  await expect.poll(()=>cards.evaluateAll(nodes=>{
    const issues:string[]=[];
    if(!nodes.length)return ['no cards'];
    for(const card of nodes){
      const b=card.getBoundingClientRect(),chart=card.querySelector('.chart')!.getBoundingClientRect();
      if(b.y<0||b.bottom>innerHeight)issues.push('card outside viewport');
      if(chart.height<=70)issues.push('chart too short: '+chart.height);
      const tools=card.querySelector('.drawing-tools')?.getBoundingClientRect();
      if(tools&&tools.bottom>chart.bottom)issues.push('tools outside chart');
    }
    return issues;
  })).toEqual([]);
}

test('signal evidence shares the ticker row only when its full text and actions fit',async({page})=>{
  await page.setViewportSize({width:1920,height:1080});await fixture(page);
  const card=page.locator('.signal-card').first(),head=card.locator('.card-head');
  await expect(head).toHaveAttribute('data-inline','true');
  const bounds=()=>head.evaluate(node=>{
    const identity=node.querySelector('.identity')!.getBoundingClientRect();
    const evidence=node.querySelector('.evidence')!.getBoundingClientRect();
    const actions=node.querySelector('.card-actions')!.getBoundingClientRect();
    return {inline:Math.abs(identity.y+identity.height/2-evidence.y-evidence.height/2)<2,
      separated:evidence.x>=identity.right&&actions.x>=evidence.right};
  });
  expect(await bounds()).toEqual({inline:true,separated:true});
  await page.setViewportSize({width:1280,height:800});
  await expect(head).toHaveAttribute('data-inline','false');
  await fits(page,'.signal-card');
  await page.getByRole('button',{name:'2×2',exact:true}).click();
  await expect(head).toHaveAttribute('data-inline','true');
  await card.locator('.evidence').click();await expect(page.locator('.inspector')).toBeVisible();
});
test('pagination preserves sound for a selected instrument on another page',async({page})=>{
  await page.setViewportSize({width:380,height:780});
  await page.addInitScript(()=>{
    localStorage.setItem('kontur.signalAlerts',JSON.stringify({sound:'single',volume:1,color:'amber'}));
    let played=0;const start=OscillatorNode.prototype.start;
    OscillatorNode.prototype.start=function(when=0){played++;start.call(this,when);};
    Object.defineProperty(window,'signalNotes',{get:()=>played});
  });
  const feed=await fixture(page);
  const next=page.getByRole('navigation',{name:'Страницы скринера'}).getByRole('button',{name:'Следующая страница'});
  await next.click();await expect(page.locator('.signal-card .ticker').first()).not.toHaveText('COIN0USDT');
  feed.signal();
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'signalNotes'))).toBe(1);
});
for(const size of [{width:1920,height:1080},{width:1366,height:768},{width:1280,height:640},{width:1280,height:480},{width:960,height:720},{width:380,height:780},{width:380,height:520}]){
  test(`chart tabs fit viewport and resize at ${size.width}x${size.height}`,async({page})=>{
    await page.setViewportSize(size);await fixture(page);
    await fits(page,'.signal-card');
    await page.screenshot({path:`output/viewport-level-tools/screener-${size.width}.png`});
    const count=await page.locator('.signal-card').count();
    if(size.width>1050&&size.height>=600)expect(count).toBe(9);else{
      expect(count).toBeLessThan(9);
      const first=await page.locator('.signal-card .ticker').first().textContent();
      await page.getByRole('navigation',{name:'Страницы скринера'}).getByRole('button',{name:'Следующая страница'}).click();
      await expect(page.locator('.signal-card .ticker').first()).not.toHaveText(first!);
      await fits(page,'.signal-card');
    }
    await page.getByRole('group',{name:'Сетка',exact:true}).getByRole('button',{name:'2×2'}).click();
    await fits(page,'.signal-card');
    if(size.width>1050&&size.height>=600)await expect(page.locator('.signal-card')).toHaveCount(4);
    await page.getByRole('button',{name:'Сетка',exact:true}).click();
    await fits(page,'.market-grid-card');
    const pages=page.getByRole('navigation',{name:'Страницы сетки'});
    await pages.getByRole('button',{name:'Следующая страница'}).click();
    await fits(page,'.market-grid-card');
    await page.setViewportSize({width:1440,height:900});
    await expect(page.locator('.market-grid-card')).toHaveCount(9);
    await fits(page,'.market-grid-card');
    await page.setViewportSize(size);await fits(page,'.market-grid-card');
    await page.screenshot({path:`output/viewport-level-tools/grid-${size.width}.png`});
  });
}

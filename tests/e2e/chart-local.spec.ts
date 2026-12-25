import {test,expect,type Page} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

const id='binance:usdt-perp:FASTUSDT';
function chart(frame:ChartFrame,count:number) {
  const now=Date.now(),step=frameMs(frame),end=frameBucket(now,frame);
  const bars=Array.from({length:count},(_,i)=>({openAt:end-(count-1-i)*step,
    open:'100',high:'104',low:'99',close:'102',turnover:'10000',final:i<count-1,quality:'complete',revision:0}));
  return {instrumentId:id,bars,signals:[],oi:[],liq:[],status:'Наблюдение',history:{nextBefore:bars[0].openAt,asOf:now}};
}
async function setup(page:Page,delay=0,pins=[id]){
  const queries:URL[]=[],changes:unknown[]=[];
  let localOnly=false,completed=false;
  await page.setViewportSize({width:1720,height:1040});
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const sub=JSON.parse(String(raw));
    if(sub.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
    if(sub.type==='chart.subscribe')socket.send(JSON.stringify({type:'chart.snapshot',generation:sub.generation,chart:chart('3m',200)}));
  }));
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,signals:[],sources:{},
        settings:{version:1,effectiveAt:0,value:profile},workspace:{version:1,value:{pins,size:9,exchanges:['binance']}}}});
      case '/api/chart-network':
        if(request.method()==='PUT'){
          changes.push([request.headers()['x-csrf-token'],request.postDataJSON()]);
          localOnly=request.postDataJSON().localOnly;
        }
        return route.fulfill({json:{localOnly,active:0,queued:0,cancelled:0,rejected:0,
          marketStream:{connections:3,bytes:40960,seconds:10,peak:5120,peakAt:1700000000000,
            binance:{active:1,perSecond:1024,frameBytes:10240,trades:10000,quotes:240,liquidations:0,other:0},
            bybit:{active:2,perSecond:2048,frameBytes:20480,trades:18500,quotes:12220,liquidations:0,other:0}},
          traffic:{charts:{requests:3,bytes:10240,errors:0,waitMs:450}}}});
      case '/api/chart':{
        queries.push(url);
        if(delay&&(!url.searchParams.has('frame')||delay>0||url.searchParams.get('frame')==='3m'))
          await new Promise(r=>setTimeout(r,Math.abs(delay)));
        const frame=url.searchParams.get('frame') as ChartFrame;
        if(frame==='3m')completed=true;
        return route.fulfill({json:chart(frame,Number(url.searchParams.get('limit')))});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  return {queries,changes,ready:()=>completed};
}
async function painted(page:Page,selector:string,count:number){
  await page.waitForFunction(({selector,count})=>{
    const list=[...document.querySelectorAll<HTMLCanvasElement>(selector+' .chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child')];
    return list.length===count&&list.every(c=>{
      const pixels=c.getContext('2d')!.getImageData(0,0,c.width,c.height).data;
      for(let i=0;i<pixels.length;i+=4)if(pixels[i]===65&&pixels[i+1]===213&&pixels[i+2]===167)return true;
      return false;
    });
  },{selector,count},{timeout:6500});
}

test('250 bars: paints the available snapshot and reopens four panels without new full reads',async({page})=>{
  const {queries,ready}=await setup(page,1100);
  const button=page.getByRole('button',{name:'Расширенный график',exact:true});
  await button.waitFor();
  const start=Date.now();
  await painted(page,'[data-testid=signal-card]',1);
  const early=!ready(),snapshotMs=Date.now()-start;
  await button.click();
  await painted(page,'.watch-plot',4);
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'hidden'});
  const reads=()=>queries.filter(q=>q.searchParams.get('frame')!=='3m').length;
  const before=reads(),reopen=Date.now();
  await button.click();
  await painted(page,'.watch-plot',4);
  const reopenMs=Date.now()-reopen;
  await page.waitForTimeout(150);
  console.log({snapshotMs,early,reopenMs,additionalRequests:reads()-before});
  expect(early).toBe(true);
  expect(reads()).toBe(before);
});

test('stage 2: slow layers cannot hold back price, covered OI costs zero exchange calls',async({page})=>{
  await setup(page);
  const gate=Promise.withResolvers<void>();
  const prices:string[]=[],layers:string[]=[],external:string[]=[];
  await page.route('**/api/chart?*',route=>{
    const q=new URL(route.request().url()).searchParams;
    prices.push(q.get('mode')??'');
    return route.fulfill({json:{...chart(q.get('frame') as ChartFrame,250),deferred:true}});
  });
  await page.route('**/api/chart-oi?*',route=>{external.push(route.request().url());return route.fulfill({json:[]});});
  await page.route('**/api/chart-layers?*',async route=>{
    const q=new URL(route.request().url()).searchParams;
    const frame=q.get('frame') as ChartFrame;
    layers.push(frame);
    await gate.promise;
    const oi=chart(frame,250).bars.map(b=>({time:b.openAt,base:'5000',mark:null,markAt:null}));
    return route.fulfill({json:{instrumentId:id,signals:[],oi,liq:[],gaps:[]}});
  });
  try{
    await page.getByTestId('signal-card').getByRole('button',{name:/^Развернуть график/}).click();
    await page.getByRole('group',{name:'Таймфрейм раскрытого графика'}).getByRole('button',{name:'1 час',exact:true}).click();
    await painted(page,'.inspector',1);
    expect(prices).toContain('sync');
    await expect.poll(()=>layers.includes('1h')).toBe(true);
    expect(external).toHaveLength(0);
  }finally{gate.resolve();}
  await expect(page.locator('.inspector .panel-legend')).toContainText('последний замер');
  await page.waitForTimeout(200);
  expect(external).toHaveLength(0);
});

test('stage 2: favorites start cache-only, live mini charts are opt-in and limited to 68 candles',async({page})=>{
  const {queries}=await setup(page);
  await page.getByRole('button',{name:'Отметить флажком FASTUSDT'}).click();
  await page.getByRole('button',{name:'Избранное',exact:true}).click();
  const mini=()=>queries.filter(q=>q.searchParams.get('frame')==='5m');
  await expect.poll(()=>mini().length).toBe(1);
  expect(mini()[0].searchParams.get('mode')).toBe('local');
  await page.getByRole('checkbox',{name:'Обновлять мини-графики с биржи'}).check();
  await expect.poll(()=>mini().at(-1)?.searchParams.get('mode')).toBe('mini');
  expect(mini().every(q=>q.searchParams.get('limit')==='68')).toBe(true);
});

test('stage 2: market NATR requires opt-in and reports partial coverage',async({page})=>{
  await setup(page);
  const requests:URL[]=[];
  await page.route('**/api/watchlist?*',route=>{
    const url=new URL(route.request().url());
    requests.push(url);
    return route.fulfill({json:url.searchParams.get('exchange')!=='binance'?[]:[id,id.replace('FAST','OTHER')].map((key,i)=>({
      id:key,exchange:'binance',symbol:key.split(':')[2],priceChange24h:2,turnover24h:'10000',trades24h:4,
      volatility24h:2,natr5m:i?null:1,natrAsOf:i?undefined:Date.now(),
    }))});
  });
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  await page.getByRole('button',{name:'NATR',exact:true}).click();
  await expect(page.getByText(/NATR · 1 из 2/)).toBeVisible();
  const scan=page.getByRole('checkbox',{name:'Рассчитывать NATR по всему рынку'});
  await expect(scan).not.toBeChecked();
  expect(requests.some(r=>r.searchParams.get('natr')==='market')).toBe(false);
  await scan.check();
  await expect.poll(()=>requests.some(r=>r.searchParams.get('natr')==='market')).toBe(true);
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  await nav.getByRole('button',{name:'Скринер',exact:true}).click();
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  await expect(scan).toBeChecked();
  await nav.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  await expect(scan).toBeChecked();
  await scan.uncheck();
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  await expect(scan).not.toBeChecked();
  await expect.poll(()=>requests.at(-1)?.searchParams.get('natr')).toBe('visible');
});

test('marks a partial snapshot until the archive catches up',async({page})=>{
  await setup(page,-2500);
  const notice=page.getByTestId('signal-card').getByText('Обновляю историю…');
  await expect(notice).toBeVisible({timeout:1800});
  await expect(notice).toBeHidden({timeout:4500});
  await painted(page,'[data-testid=signal-card]',1);
});

test('expanded panels do not queue behind a covered grid',async({page})=>{
  const {queries}=await setup(page,-9000,[id,...Array.from({length:8},(_,i)=>id.replace('FAST','OTHER'+i))]);
  await expect.poll(()=>queries.length).toBeGreaterThanOrEqual(4);
  await page.getByRole('button',{name:'Расширенный график',exact:true}).first().click();
  await painted(page,'.watch-plot',4);
});

test('one initial full request for the single inspector, even on a large timeframe',async({page})=>{
  const {queries}=await setup(page);
  await page.getByTestId('signal-card').getByRole('button',{name:/^Развернуть график/}).click();
  await page.getByRole('group',{name:'Таймфрейм раскрытого графика'}).getByRole('button',{name:'1 час',exact:true}).click();
  await painted(page,'.inspector',1);
  await page.waitForTimeout(200);
  expect(queries.filter(q=>q.searchParams.get('frame')==='1h'&&q.searchParams.get('limit')==='250')).toHaveLength(1);
});

test('the chart network switch takes effect immediately without saving a settings version',async({page})=>{
  const {changes}=await setup(page);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Графики',exact:true}).click();
  const control=page.getByRole('checkbox',{name:'Только локальные графики'});
  await expect(control).toBeVisible({timeout:3000});
  await page.getByText('Диагностика загрузки',{exact:true}).click();
  await expect(page.getByText(/Свечи · 3 запр.*10 КиБ.*150 мс/)).toBeVisible();
  await expect(page.getByText(/Binance · 1 КиБ\/с/)).toBeVisible();
  await expect(page.getByText(/Bybit · 2 КиБ\/с/)).toBeVisible();
  await expect(page.getByText(/Пик за секунду · 5 КиБ/)).toBeVisible();
  await control.click();
  await expect.poll(()=>changes).toEqual([['test',{localOnly:true}]]);
  await expect(control).toBeChecked();
  await control.click();
  await expect.poll(()=>changes.length).toBe(2);
  await expect(control).not.toBeChecked();
});

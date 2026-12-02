import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {chartFrames,frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';

test('opens one or four charts with the same metrics from each trading tab',async({page})=>{
  test.setTimeout(60_000);
  const at=Date.now(),id='binance:usdt-perp:CHARTUSDT';
  const bars=(frame:ChartFrame,until:number)=>Array.from({length:90},(_,i)=>({
    openAt:frameBucket(until,frame)-(90-i)*frameMs(frame),open:'100',high:'104',low:'99',close:i%2?'102':'101',
    turnover:'20000',quality:'complete' as const,revision:0,final:true,
  }));
  const signal:Signal={id:'open-modes-volume',seq:1,instrumentId:id,ruleId:'volume',episodeKey:'t',settingsVersion:1,
    marketAt:at-120_000,createdAt:at-120_000,receivedAt:at-120_000,count24h:1,previousAt:null,evidence:{turnover:'100000',multiple:'4'}};
  const observed=new Set<string>();
  const failures:string[]=[];
  page.on('pageerror',error=>failures.push(error.message));
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const sub=JSON.parse(String(raw));
    if(sub.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:1}));
  }));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:1,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},signals:[signal],sources:{}}});
      case '/api/watchlist':return route.fulfill({json:[{id,exchange:'binance',symbol:'CHARTUSDT',
        turnover24h:'55000000',priceChange24h:2,trades24h:150,volatility24h:5,natr5m:1.4}]});
      case '/api/signals':return route.fulfill({json:{signals:[signal],cursor:null}});
      case '/api/signals/'+signal.id:return route.fulfill({json:{context:[],panels:{oi:[],liq:[]},episode:null}});
      case '/api/instrument-metrics':return route.fulfill({json:{turnover24h:'55000000',priceChange24h:2,natr5m:1.4,correlationBtc:.65,
        funding:{rate:.0001,nextAt:at+7200000}}});
      case '/api/chart': {
        const param=url.searchParams.get('frame') as ChartFrame;
        const frame=chartFrames.includes(param)?param:'3m';
        const cutoff=url.searchParams.get('at');
        if(cutoff)observed.add(frame+':'+cutoff);
        const until=Number(url.searchParams.get('before'))||Number(cutoff)||at;
        return route.fulfill({json:{instrumentId:id,bars:bars(frame,until),oi:[],liq:[],signals:[],status:'Наблюдение',
          history:{nextBefore:null,asOf:until}}});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  const nav=page.getByRole('navigation',{name:'Разделы'});
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('button',{name:'Формации',exact:true})).toHaveCount(0);
  await nav.getByRole('button',{name:'Настройки',exact:true}).click();
  const settings=page.getByRole('navigation',{name:'Разделы настроек'});
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('button',{name:'Формации',exact:true})).toHaveCount(0);
  const pane=page.getByRole('dialog',{name:'Расширенный график инструмента'});
  for(const [tab,entry,frames] of [
    ['Сетка','.market-grid-card',['1м','5м','15м','4 часа']],
    ['Скринер','.signal-card',['1м','5м','15м','4 часа']],
    ['Журнал','.journal-entry',['1м','5м','15м','4 часа']],
  ] as const){
    if(tab==='Журнал')await nav.getByRole('button',{name:/^Журнал/}).click();
    else await nav.getByRole('button',{name:tab,exact:true}).click();
    const tile=page.locator(entry).filter({hasText:'CHARTUSDT'}).first();
    await tile.getByRole('button',{name:/^Развернуть график/}).click();
    const single=page.getByRole('complementary',{name:'График инструмента'});
    await expect(single.getByRole('group',{name:'Показатели монеты'})).toContainText('55M');
    await single.getByRole('button',{name:'Закрыть',exact:true}).click();
    await tile.getByRole('button',{name:'Расширенный график',exact:true}).click();
    const metrics=pane.getByRole('group',{name:'Показатели монеты'});
    await expect(metrics).toContainText('55M');
    await expect(pane.locator('.watch-plot h2')).toHaveText([...frames]);
    for(const plot of await pane.locator('.watch-plot').all())
      await expect(plot.locator('.chart-surface canvas').first()).toBeVisible();
    await metrics.getByText('55M',{exact:true}).hover();
    await expect(pane.getByRole('tooltip')).toContainText('Оборот за 24 ч');
    if(tab==='Журнал'){
      await expect(pane.getByRole('button',{name:'На момент события'})).toHaveAttribute('aria-pressed','true');
      for(const f of ['1m','5m','15m','4h'])expect(observed.has(f+':'+signal.marketAt)).toBe(true);
    }
    await pane.getByRole('button',{name:'Закрыть',exact:true}).click();
  }
  expect(failures).toEqual([]);
});

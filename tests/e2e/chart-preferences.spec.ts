import {expect,test} from '@playwright/test';
import type {Locator,Page} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Workspace} from '../../packages/contracts/src/settings.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

const at=Date.UTC(2026,11,4,12);
const id='binance:usdt-perp:BTCUSDT';
async function setup(page:Page,initial:Workspace) {
  let workspace={version:7,value:initial};
  const saves:unknown[]=[];
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname) {
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,workspace,settings:{version:1,effectiveAt:at,
        value:{...profile,screenerChartDepth:180,watchlistChartDepth:120}},signals:[],sources:{}}});
      case '/api/workspace': {
        const body=route.request().postDataJSON();saves.push(body);
        if(body.expectedVersion!==workspace.version)return route.fulfill({status:409,json:{error:'version conflict'}});
        workspace={version:workspace.version+1,value:body.value};return route.fulfill({json:workspace});
      }
      case '/api/watchlist': {
        const exchange=url.searchParams.get('exchange');
        return route.fulfill({json:[{id:exchange+':usdt-perp:BTCUSDT',exchange,symbol:'BTCUSDT',turnover24h:'10000000',
          trades24h:1000,priceChange24h:3,natr5m:1.2,volatility24h:4}]});
      }
      case '/api/chart': {
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        const length=Math.min(310,Number(url.searchParams.get('limit')??310));
        const bars=Array.from({length},(_,i)=>({openAt:frameBucket(at,frame)-(length-i-1)*frameMs(frame),
          open:'100',high:'110',low:'99',close:'103',turnover:'20000',quality:'complete',revision:0,final:true}));
        return route.fulfill({json:{instrumentId:url.searchParams.get('instrumentId'),bars,signals:[],oi:[],liq:[],
          status:'Наблюдение',history:{nextBefore:null,asOf:at}}});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  return {saves,current:()=>workspace};
}
const count=(container:Locator)=>container.locator('.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child').evaluate(el=>{
  const canvas=el as HTMLCanvasElement;
  const {width,height}=canvas,data=canvas.getContext('2d')!.getImageData(0,0,width,height).data;
  for(let y=0;y<height;y++) {
    let runs=0,previous=false;
    for(let x=0;x<width;x++) {
      const i=(y*width+x)*4,green=data[i]===65&&data[i+1]===213&&data[i+2]===167;
      if(green&&!previous)runs++;previous=green;
    }
    if(runs>10)return runs;
  }
  return 0;
});

test('independent grid venues inherit legacy selection and persist with server workspace versions',async({page})=>{
  const state=await setup(page,{size:9,pins:[id],exchanges:['bybit']});
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  await expect(page.getByTestId('market-grid-card').locator('.exchange')).toHaveText('Bybit');
  expect(state.saves).toHaveLength(0);
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('navigation',{name:'Разделы настроек'}).getByRole('button',{name:'Биржи',exact:true}).click();
  const screener=page.getByRole('group',{name:'Биржи скринера',exact:true});
  const market=page.getByRole('group',{name:'Биржи сетки',exact:true});
  await expect(screener.getByRole('button',{name:'Bybit',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(market.getByRole('button',{name:'Bybit',exact:true})).toHaveAttribute('aria-pressed','true');
  await market.getByRole('button',{name:'Binance',exact:true}).click();
  await expect(market.getByRole('button',{name:'Binance',exact:true})).toHaveAttribute('aria-pressed','true');
  await screener.getByRole('button',{name:'Все биржи',exact:true}).click();
  await expect(screener.getByRole('button',{name:'Все биржи',exact:true})).toHaveAttribute('aria-pressed','true');
  expect(state.saves).toEqual([
    {expectedVersion:7,value:{size:9,pins:[id],exchanges:['bybit'],marketExchanges:['binance']}},
    {expectedVersion:8,value:{size:9,pins:[id],exchanges:['binance','bybit'],marketExchanges:['binance']}},
  ]);
  // Source eligibility remains the separate settings.exchanges value.
  for(const source of await page.locator('.market-settings-toggle input').all())await expect(source).toBeChecked();
  await page.getByRole('dialog',{name:'Настройки'}).getByRole('button',{name:'Закрыть',exact:true}).click();
  await expect(page.getByTestId('market-grid-card').locator('.exchange')).toHaveText('Binance');
  await nav.getByRole('button',{name:'Скринер',exact:true}).click();
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  await expect(page.getByTestId('market-grid-card').locator('.exchange')).toHaveText('Binance');
  await page.reload();
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  await expect(page.getByTestId('market-grid-card').locator('.exchange')).toHaveText('Binance');
  expect(state.current().value.exchanges).toEqual(['binance','bybit']);
  expect(state.saves).toHaveLength(2);
});

test('saved expanded depth applies to single and four charts from screener and grid',async({page})=>{
  await page.setViewportSize({width:1800,height:1100});
  await setup(page,{size:9,pins:[id],exchanges:['binance'],marketExchanges:['binance']});
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  for(const tab of ['Скринер','Сетка']) {
    await nav.getByRole('button',{name:tab,exact:true}).click();
    const card=page.getByTestId(tab==='Скринер'?'signal-card':'market-grid-card').first();
    await card.getByRole('button',{name:/^Развернуть график/}).click();
    const single=page.getByRole('complementary',{name:'График инструмента'});
    await expect.poll(()=>count(single)).toBe(120);
    await single.getByRole('button',{name:'Закрыть',exact:true}).click();
    await card.getByRole('button',{name:'Расширенный график',exact:true}).click();
    const expanded=page.getByRole('dialog',{name:'Расширенный график инструмента'});
    await expanded.screenshot({path:'output/chart-preferences-four.png'});
    for(const frame of ['1м','5м','15м','1 час']) {
      await expect.poll(()=>count(expanded.getByRole('region',{name:frame,exact:true})),{message:tab+' '+frame}).toBe(120);
    }
    await expanded.getByRole('button',{name:'Развернуть 1 час',exact:true}).click();
    await expect.poll(()=>count(single)).toBe(120);
    await single.getByRole('button',{name:'Закрыть',exact:true}).click();
  }
});

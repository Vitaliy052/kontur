import {expect,test,type Locator,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

const at=Date.UTC(2026,11,4,12);
const coins=['BTC','ETH','SOL','ZEC','SUI','LINK','AVAX','AAVE','NEAR'];
const ids=coins.map(symbol=>'binance:usdt-perp:'+symbol+'USDT');
const output='output/chart-history-repair-2/design-B';
function chart(id:string,frame:ChartFrame,end=at){
  const bars=Array.from({length:180},(_,i)=>{
    const open=100+i*.025+Math.sin(i*.18)*.65,close=open+Math.sin(i*1.7)*.28;
    return {openAt:frameBucket(end,frame)-(179-i)*frameMs(frame),open:open.toFixed(2),close:close.toFixed(2),high:(Math.max(open,close)+.2).toFixed(2),low:(Math.min(open,close)-.2).toFixed(2),turnover:String(12000+Math.abs(Math.sin(i))*18000),quality:'complete',revision:0,final:true};
  });
  return {instrumentId:id,tickSize:'0.01',bars,oi:bars.map(bar=>({time:bar.openAt,base:String(1500000+(bar.openAt-at)/60000*2+Math.sin((bar.openAt-at)/60000*.02)*100),mark:'100',markAt:bar.openAt})),liq:[],signals:[],status:'Наблюдение',history:{nextBefore:null,asOf:end}};
}

async function fixture(page:Page,theme:string){
  await page.addInitScript(theme=>localStorage.setItem('kontur.theme',theme),theme);
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
    if(message.type==='chart.subscribe')for(const id of message.ids)socket.send(JSON.stringify({type:'chart.snapshot',generation:message.generation,chart:chart(id,'3m')}));
  }));
  let workspace={version:1,value:{pins:ids,size:9,exchanges:['binance'],marketExchanges:['binance']}};
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'spacing-fixture'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,workspace,settings:{version:1,effectiveAt:at,value:profile},signals:[],sources:{}}});
      case '/api/workspace':workspace={version:workspace.version+1,value:route.request().postDataJSON().value};return route.fulfill({json:workspace});
      case '/api/watchlist':return route.fulfill({json:url.searchParams.get('exchange')==='bybit'?[]:coins.map((symbol,i)=>({id:ids[i],exchange:'binance',symbol:symbol+'USDT',turnover24h:'55000000',priceChange24h:6-i*.2,trades24h:15000,volatility24h:7,natr5m:.82}))});
      case '/api/instrument-metrics':return route.fulfill({json:{turnover24h:'55000000',priceChange24h:6,natr5m:.82,correlationBtc:.87,funding:{rate:.0001,nextAt:at+7200000}}});
      case '/api/chart':{
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        const end=Number(url.searchParams.get('at'))||at;
        return route.fulfill({json:chart(url.searchParams.get('instrumentId')!,frame,end)});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
}

async function layout(page:Page,cards:Locator,grid?:Locator){
  await expect(cards.first().locator('.chart-surface canvas').first()).toBeVisible();
  for(const card of await cards.all())await expect.soft(card).toHaveCSS('border-radius','4px',{timeout:100});
  if(grid){
    await expect.soft(grid).toHaveCSS('gap','4px',{timeout:100});
    const distances=await cards.evaluateAll(nodes=>{
      const rects=nodes.map(node=>node.getBoundingClientRect());
      const first=rects[0],right=rects.find(rect=>Math.abs(rect.top-first.top)<1&&rect.left>first.left+1),below=rects.find(rect=>Math.abs(rect.left-first.left)<1&&rect.top>first.top+1);
      return {horizontal:right?right.left-first.right:null,vertical:below?below.top-first.bottom:null};
    });
    for(const distance of Object.values(distances))if(distance!==null)expect.soft(distance).toBeCloseTo(4,0);
  }
  expect.soft(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const bounds=await cards.evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width};}));
  const width=page.viewportSize()!.width;
  for(const bound of bounds){expect.soft(bound.left).toBeGreaterThanOrEqual(0);expect.soft(bound.right).toBeLessThanOrEqual(width);expect.soft(bound.width).toBeGreaterThan(250);}
}

for(const width of [1280,380])for(const theme of ['dark','light'])test(`B chart spacing ${width}px ${theme}`,async({page})=>{
  test.setTimeout(60_000);
  await mkdir(output,{recursive:true});
  await page.setViewportSize({width,height:1000});
  const failures:string[]=[];page.on('pageerror',error=>failures.push(error.message));
  await fixture(page,theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  const nav=page.getByRole('navigation',{name:'Разделы',exact:true});
  const shot=async(name:string)=>{await page.screenshot({path:`${output}/${process.env.SPACING_PHASE??'green'}-${width}-${theme}-${name}.png`,fullPage:true});};
  await nav.getByRole('button',{name:'Скринер',exact:true}).click();
  await expect(page.locator('.signal-card')).toHaveCount(width>1050?9:2);
  await layout(page,page.locator('.signal-card'),page.locator('.tiles'));
  await expect(page.locator('.signal-card').first()).toHaveCSS('background-color',theme==='dark'?'rgb(19, 25, 32)':'rgb(255, 255, 255)');
  await expect(page.locator('.signal-card').first()).toHaveCSS('border-top-width','1px');
  await shot('screener');
  await page.getByRole('group',{name:'Сетка',exact:true}).getByRole('button',{name:'2×2',exact:true}).click();
  await expect(page.locator('.signal-card')).toHaveCount(width>1050?4:2);
  await layout(page,page.locator('.signal-card'),page.locator('.tiles'));
  await shot('screener-four');
  await nav.getByRole('button',{name:'Сетка',exact:true}).click();
  const cards=page.locator('.market-grid-card');
  await expect(cards).toHaveCount(width>1050?9:2);
  await layout(page,cards,page.locator('.market-grid-plots'));
  await shot('market');
  await cards.first().getByRole('button',{name:'Расширенный график',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Расширенный график инструмента'});
  await expect(dialog.locator('.watch-plot')).toHaveCount(4);
  await expect.soft(dialog).toHaveCSS('border-radius','4px',{timeout:100});
  await layout(page,dialog.locator('.watch-plot'),dialog.locator('.watch-plots'));
  await shot('expanded');
  await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();
  await cards.first().getByRole('button',{name:/^Развернуть график/}).click();
  const single=page.getByRole('complementary',{name:'График инструмента'});
  await layout(page,single);
  await shot('single');
  await single.getByRole('button',{name:'Закрыть',exact:true}).click();
  await nav.getByRole('button',{name:'Список наблюдения',exact:true}).click();
  await expect(page.locator('.watch-main .watch-plot')).toHaveCount(4);
  await layout(page,page.locator('.watch-main .watch-plot'),page.locator('.watch-main .watch-plots'));
  await shot('watch-four');
  await page.getByRole('button',{name:/^Количество графиков/}).click();
  await page.getByRole('group',{name:'Количество графиков',exact:true}).getByRole('button',{name:'1 график',exact:true}).click();
  await expect(page.locator('.watch-main .watch-plot')).toHaveCount(1);
  await layout(page,page.locator('.watch-main .watch-plot'),page.locator('.watch-main .watch-plots'));
  await shot('watch-one');
  expect(failures).toEqual([]);
});

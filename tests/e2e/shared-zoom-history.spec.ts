import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

for(const tab of ['Скринер','Сетка'])for(const frame of ['3m','5m'] as const){
  test(`${tab}: shared zoom backfills every chart without touching the followers (${frame})`,async({page})=>{
    await page.setViewportSize({width:1500,height:1000});
    const at=Date.now();
    const ids=Array.from({length:3},(_,i)=>'binance:usdt-perp:ZOOM'+i+'USDT');
    const requests=new Map(ids.map(id=>[id,0]));
    const bars=(frame:ChartFrame,before:number,count=120)=>Array.from({length:count},(_,i)=>({
      openAt:frameBucket(before,frame)-(count-i)*frameMs(frame),open:'100',high:'104',low:'99',close:'102',
      turnover:'20000',quality:'complete',revision:0,final:true}));
    const chart=(id:string)=>({instrumentId:id,bars:bars('3m',at),signals:[],oi:[],liq:[],status:'Наблюдение'});
    await page.addInitScript(()=>localStorage.setItem('kontur.drawingKeys',JSON.stringify({gridZoom:'KeyV'})));
    await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
      const message=JSON.parse(String(raw));
      if(message.type==='chart.subscribe')for(const id of message.ids)socket.send(JSON.stringify({
        type:'chart.snapshot',generation:message.generation,chart:chart(id)}));
    }));
    await page.route('**/api/**',route=>{
      const url=new URL(route.request().url());
      switch(url.pathname){
        case '/api/session':return route.fulfill({json:{csrf:'test'}});
        case '/api/bootstrap':return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:at,value:{...profile,screenerChartDepth:60}},
          workspace:{version:1,value:{pins:ids,size:9,exchanges:['binance','bybit']}},signals:[],sources:{}}});
        case '/api/watchlist':return route.fulfill({json:url.searchParams.get('exchange')==='bybit'?[]:ids.map((id,i)=>({
          id,exchange:'binance',symbol:id.split(':')[2],priceChange24h:10-i,turnover24h:'10000000',volatility24h:5,natr5m:1.2,trades24h:1000}))});
        case '/api/chart':{
          const id=url.searchParams.get('instrumentId')!,f=url.searchParams.get('frame') as ChartFrame;
          const before=url.searchParams.get('before');
          if(before)requests.set(id,(requests.get(id)??0)+1);
          const data=bars(f,before?Number(before):at);
          return route.fulfill({json:{...chart(id),bars:data,history:{nextBefore:data[0].openAt,asOf:at}}});
        }
        default:return route.fulfill({json:[]});
      }
    });
    await page.goto('/');
    if(tab==='Сетка')await page.getByRole('button',{name:tab,exact:true}).click();
    await page.getByRole('group',{name:tab==='Скринер'?'Таймфрейм скринера':'Таймфрейм сетки'})
      .getByRole('button',{name:frame==='3m'?'3м':'5м',exact:true}).click();
    const cards=page.getByTestId(tab==='Скринер'?'signal-card':'market-grid-card');
    const plots=cards.locator('.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child');
    await expect(plots).toHaveCount(3);
    await page.keyboard.press('v');
    await expect(page.getByRole('button',{name:/Масштаб графиков/})).toHaveAttribute('aria-pressed','true');
    const area=(await plots.first().boundingBox())!;
    await page.mouse.move(area.x+area.width*.7,area.y+area.height*.5);
    for(let i=0;i<8;i++){await page.mouse.wheel(0,160);await page.waitForTimeout(140);}
    await expect.poll(()=>ids.map(id=>(requests.get(id)??0)>0)).toEqual([true,true,true]);
    const before=ids.map(id=>requests.get(id)??0);
    for(let i=0;i<6;i++){await page.mouse.wheel(0,160);await page.waitForTimeout(140);}
    // The source may have prefetched more already; followers must keep backfilling.
    await expect.poll(()=>ids.slice(1).map((id,i)=>(requests.get(id)??0)>before[i+1])).toEqual([true,true]);
  });
}

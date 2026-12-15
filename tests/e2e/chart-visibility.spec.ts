import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';

test('loads visible timeframes, backs off on errors and stops polling after scroll',async({page})=>{
  const id='binance:usdt-perp:LIVEUSDT';
  await page.setViewportSize({width:540,height:520});
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  const requests:string[]=[];
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    if(JSON.parse(String(raw)).type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
  }));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,signals:[],sources:{},
        settings:{version:1,effectiveAt:0,value:profile},workspace:{version:1,value:{pins:[id],size:4,exchanges:['binance']}}}});
      case '/api/chart':{
        const frame=url.searchParams.get('frame')!;
        requests.push(frame);
        if(frame==='1m')return route.fulfill({status:503,json:{error:'unavailable'}});
        return route.fulfill({json:{instrumentId:id,bars:[],oi:[],liq:[],signals:[],history:{nextBefore:null}}});
      }
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Расширенный график',exact:true}).click();
  const plots=page.getByRole('dialog').locator('.watch-plot');
  const minutes=()=>requests.filter(frame=>frame==='1m').length;
  await expect(plots.first()).toContainText('Повторю через 1 с');
  expect(requests).not.toContain('1h');
  await page.clock.runFor(999);expect(minutes()).toBe(1);
  await page.clock.runFor(1);
  await expect(plots.first()).toContainText('Повторю через 2 с');
  await page.clock.runFor(1999);expect(minutes()).toBe(2);
  await page.clock.runFor(1);
  await expect(plots.first()).toContainText('Повторю через 4 с');
  await plots.last().scrollIntoViewIfNeeded();
  await expect.poll(()=>requests.includes('1h')).toBe(true);
  await page.clock.runFor(8500);
  expect(minutes()).toBe(3);
  await plots.first().scrollIntoViewIfNeeded();
  await expect.poll(minutes).toBe(4);
});

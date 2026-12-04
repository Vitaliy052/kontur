import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';

test('both volume tracks end at the thumb centres at zero and one hundred',async({page})=>{
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    if(JSON.parse(String(raw)).type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
  }));
  await page.route('**/api/**',route=>{
    switch(new URL(route.request().url()).pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,signals:[],sources:{},settings:{version:1,effectiveAt:0,value:profile},workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}}}});
      case '/api/price-alerts':return route.fulfill({json:{alerts:[],events:[],cursor:0}});
      case '/api/telegram':return route.fulfill({json:{configured:false,connected:false,pending:0,failed:0}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await page.getByRole('button',{name:'Уведомления',exact:true}).click();
  const controls=page.locator('.volume-slider');
  await expect(controls).toHaveCount(2);
  for(const control of await controls.all()){
    const slider=control.getByRole('slider'),track=control.locator('.volume-slider-track');
    await slider.scrollIntoViewIfNeeded();
    await slider.focus();await slider.press('Home');
    await expect(slider).toHaveValue('0');
    const box=(await slider.boundingBox())!,rail=(await track.boundingBox())!;
    expect(Math.abs(rail.x-(box.x+8))).toBeLessThan(.75);
    expect(Math.abs(rail.x+rail.width-(box.x+box.width-8))).toBeLessThan(.75);
    await expect(slider).toHaveCSS('padding-left','0px');
    await slider.press('End');await expect(slider).toHaveValue('100');
    await slider.press('ArrowLeft');await expect(slider).toHaveValue('99');
  }
  await controls.first().scrollIntoViewIfNeeded();
  await page.getByRole('dialog',{name:'Настройки'}).screenshot({path:'output/chart-grid-refinement/volume-controls.png'});
});

import {test,expect} from '@playwright/test';
import type {Locator,Page} from '@playwright/test';

test.skip(process.env.TEST_REPLAY!=='1','Requires tools/replay/check-browser.ts isolated server');

async function checkPointer(page:Page,chart:Locator,plot:Locator) {
  await expect(plot).toBeVisible();
  const area=(await plot.boundingBox())!;
  const x=Math.round(area.x+area.width*.44);
  const y=Math.round(area.y+area.height*.45);
  const crosshair=chart.locator('.chart-crosshair-center');

  // The center must move on every pixel even when two positions fall inside a single candle.
  for(const offset of [0,1,2,3]) {
    await page.mouse.move(x+offset,y-offset);
    await expect(crosshair).toBeVisible({timeout:2_000});
    const center=(await crosshair.boundingBox())!;
    expect(Math.abs(center.x+center.width/2-(x+offset))).toBeLessThan(.75);
    expect(Math.abs(center.y+center.height/2-(y-offset))).toBeLessThan(.75);
    expect(await page.evaluate(({x,y})=>getComputedStyle(document.elementFromPoint(x,y)!).cursor,{x:x+offset,y:y-offset})).toBe('none');
  }

  const axisX=Math.ceil(area.x+area.width)+3;
  await page.mouse.move(axisX,y);
  await expect(crosshair).toBeHidden();
  expect(await page.evaluate(({x,y})=>getComputedStyle(document.elementFromPoint(x,y)!).cursor,{x:axisX,y})).not.toBe('none');
}

test('the free crosshair follows each pixel in tiles and expanded panes',async({page})=>{
  await page.goto('/');
  await page.getByLabel('Пароль владельца').fill(process.env.TEST_OWNER_PASSWORD??'kontur-local-owner-test');
  await page.getByRole('button',{name:'Войти'}).click();
  const card=page.getByTestId('signal-card').filter({hasText:'SOLUSDT'});
  const tile=card.locator('.chart');
  const paneCanvas='tr:not(:last-child) > td:nth-child(2) > div > canvas:first-child';
  await checkPointer(page,tile,tile.locator(paneCanvas).first());

  await card.getByRole('button',{name:'Развернуть график SOLUSDT'}).click();
  const expanded=page.getByRole('complementary',{name:'График инструмента'}).locator('.chart');
  const panes=expanded.locator(paneCanvas);
  await expect(panes).toHaveCount(2);
  for(const index of [0,1]) await checkPointer(page,expanded,panes.nth(index));
});

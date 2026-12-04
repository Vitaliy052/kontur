import {expect,test} from '@playwright/test';

test.skip(process.env.TEST_PRICE_REPLAY!=='1','Requires tools/replay/check-browser.ts isolated server');
test('real PostgreSQL crossing delivers one price toast and remains silent after reload',async({page})=>{
  await page.goto('/');
  await page.getByLabel('Пароль владельца').fill(process.env.TEST_OWNER_PASSWORD??'audit-replay-test-only');
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  const card=page.getByTestId('signal-card').filter({hasText:'SOLUSDT'});
  await expect(card).toBeVisible();
  await card.getByRole('button',{name:'Сигнальный уровень',exact:true}).click();
  const canvas=card.locator('.chart-surface canvas').first(),box=(await canvas.boundingBox())!;
  await page.mouse.click(box.x+box.width*.5,box.y+box.height*.4);
  const editor=page.getByRole('dialog',{name:'Сигнальный уровень'});
  await editor.getByLabel('Цена уровня').fill('100.5');
  await editor.getByRole('button',{name:'Создать уровень'}).click();
  await expect(editor).toHaveCount(0);
  const {csrf}=await (await page.request.get('/api/session')).json();
  const send=async(price:string)=>{
    const response=await page.request.post('/api/test/price-trade',{headers:{origin:new URL(page.url()).origin,'x-csrf-token':csrf},data:{price}});
    expect(response.ok()).toBe(true);
  };
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await send('100');
  await expect(page.locator('.price-alert-toast')).toHaveCount(0);
  await send('100.5');
  await expect(page.locator('.price-alert-toast')).toHaveCount(1);
  await expect(page.locator('.price-alert-toast')).toContainText('100.5');
  await send('101');await send('99');
  const snapshot=await (await page.request.get('/api/price-alerts')).json();
  expect(snapshot.events).toHaveLength(1);
  expect(snapshot.alerts[0]).toMatchObject({enabled:false,price:'100.5'});
  await page.reload();
  await expect(card).toBeVisible();
  await expect(page.locator('.price-alert-toast')).toHaveCount(0);
  await page.screenshot({path:'output/price-alerts/real-replay.png'});
});

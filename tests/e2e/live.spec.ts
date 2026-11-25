import {test,expect} from '@playwright/test';

test.skip(!process.env.TEST_LIVE,'Requires a local test instance with live exchange access');

test('shows a real Binance signal alongside live Binance and Bybit charts',async({page})=>{
  await page.setViewportSize({width:1440,height:1150});
  await page.goto('/');
  await page.getByLabel('Пароль владельца').fill(process.env.TEST_OWNER_PASSWORD??'kontur-local-owner-test');
  await page.getByRole('button',{name:'Войти'}).click();
  await expect(page.getByTestId('signal-card')).toHaveCount(9);
  for(const card of await page.getByTestId('signal-card').all()) await expect(card).toBeInViewport();
  const binance=page.getByTestId('signal-card').filter({hasText:'BTCUSDT'}).filter({hasText:'Binance'});
  const bybit=page.getByTestId('signal-card').filter({hasText:'BTCUSDT'}).filter({hasText:'Bybit'});
  await expect(binance.locator('canvas').first()).toBeVisible();
  await expect(bybit.locator('canvas').first()).toBeVisible();
  await expect(binance.getByRole('button',{name:/Всплеск объёма/})).toBeVisible();
  const lastCandle=async(exchange:string)=>{
    return page.evaluate(async exchange=>{
      const response=await fetch('/api/chart?instrumentId='+exchange+'%3Ausdt-perp%3ABTCUSDT&limit=1');
      const chart=await response.json();
      const bar=chart.bars.at(-1);
      return bar&&{openAt:bar.openAt,turnover:bar.turnover};
    },exchange);
  };
  const [a,b]=await Promise.all([lastCandle('binance'),lastCandle('bybit')]);
  expect(a?.turnover).toBeTruthy();
  expect(b?.turnover).toBeTruthy();
  await expect.poll(()=>lastCandle('binance')).not.toEqual(a);
  await expect.poll(()=>lastCandle('bybit')).not.toEqual(b);
  if(process.env.TEST_SCREENSHOT) await page.screenshot({path:process.env.TEST_SCREENSHOT});
});

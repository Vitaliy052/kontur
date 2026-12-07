import {expect,test} from '@playwright/test';
import type {Request} from '@playwright/test';
import type {Drawing} from '../../packages/contracts/src/drawings.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs} from '../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../packages/contracts/src/time.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';

test('drag edits the ray stroke, trend endpoints and body, and rectangle in place',async({page})=>{
  // Leave room between the drawings: this scenario tests dragging, not overlapping hit targets.
  await page.setViewportSize({width:1440,height:1150});
  const instrumentId='binance:usdt-perp:BTCUSDT';
  const at=Date.UTC(2026,10,26,12);
  const signal:Signal={instrumentId,ruleId:'volume',id:'volume-1',seq:1,marketAt:at,
    receivedAt:at,createdAt:at,episodeKey:'volume',settingsVersion:1,count24h:1,previousAt:null,evidence:{multiple:'4',turnover:'50000'}};
  const rows=new Map<string,Drawing>();
  const edits:Request[]=[];
  let nextId=0;
  const candles=(frame:ChartFrame)=>Array.from({length:80},(_,i)=>({openAt:frameBucket(at,frame)-(79-i)*frameMs(frame),
    open:'100',high:'104',low:'99',close:'102',turnover:'2000',final:i<79,quality:'complete',revision:0}));
  const chartData={instrumentId,signals:[signal],oi:[],liq:[],status:'Наблюдение'};
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='chart.subscribe'&&message.ids.includes(instrumentId)) socket.send(JSON.stringify({
      type:'chart.snapshot',generation:message.generation,chart:{...chartData,bars:candles('3m').slice(-2)},
    }));
  }));
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url());
    switch(url.pathname) {
      case '/api/session': return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap': return route.fulfill({json:{cursor:1,settings:{version:1,effectiveAt:at,value:profile},
        workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},sources:{},signals:[signal],signalAlternatives:[]}});
      case '/api/chart': {
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        return route.fulfill({json:{...chartData,bars:candles(frame),
          history:{nextBefore:null,asOf:at}}});
      }
      case '/api/drawings': {
        if(request.method()==='GET') return route.fulfill({json:[...rows.values()]});
        const drawing={id:String(++nextId),version:1,value:request.postDataJSON().value};
        rows.set(drawing.id,drawing);
        return route.fulfill({status:201,json:drawing});
      }
    }
    const drawingId=url.pathname.match(/^\/api\/drawings\/(.+)$/)?.[1];
    if(drawingId) {
      const old=rows.get(drawingId),body=request.postDataJSON();
      if(!old||old.version!==body.expectedVersion) return route.fulfill({status:409,json:{error:'Конфликт версий'}});
      if(request.method()==='DELETE') {
        rows.delete(drawingId);
        return route.fulfill({status:204});
      }
      edits.push(request);
      const drawing={id:drawingId,version:old.version+1,value:body.value};
      rows.set(drawingId,drawing);
      return route.fulfill({json:drawing});
    }
    return route.fulfill({json:[]});
  });
  await page.goto('/');
  const chart=page.getByTestId('signal-card').locator('.chart');
  const plot=chart.locator('.chart-surface tr > td:nth-child(2) > div > canvas:first-child').first();
  await expect(plot).toBeVisible();
  const box=(await plot.boundingBox())!;
  const p=(x:number,y:number)=>[box.x+x,box.y+y] as const;
  const point=(x:number,y:number)=>p(Math.round(box.width*x),Math.round(box.height*y));
  async function create(tool:string,from:readonly [number,number],to?:readonly [number,number]):Promise<Drawing> {
    const button=chart.getByRole('button',{name:tool,exact:true});
    await button.click();
    const saved=page.waitForResponse(response=>response.url().endsWith('/api/drawings')&&response.request().method()==='POST');
    await page.mouse.click(...from);
    if(to) await page.mouse.click(...to);
    const drawing=await (await saved).json();
    await expect(button).toHaveAttribute('aria-pressed','false');
    return drawing;
  }
  async function move(old:Drawing,start:readonly [number,number],dx:number,dy:number):Promise<Drawing> {
    const count=edits.length;
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(start[0]+dx,start[1]+dy,{steps:5});
    await expect(chart.locator('.chart-surface')).toHaveAttribute('data-drawing-cursor','grabbing');
    expect(edits).toHaveLength(count);
    const saved=page.waitForResponse(response=>response.url().endsWith('/api/drawings/'+old.id)&&response.request().method()==='PATCH',
      {timeout:3000});
    await page.mouse.up();
    const response=await saved;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON().expectedVersion).toBe(old.version);
    expect(edits).toHaveLength(count+1);
    return response.json();
  }
  const ray=await create('Горизонтальный луч',point(.34,.32));
  await page.mouse.click(...point(.73,.32));
  expect(edits).toHaveLength(0);
  const movedRay=await move(ray,point(.73,.32),12,16);
  expect(ray.value.kind).toBe('ray');
  expect(movedRay.value.kind).toBe('ray');
  if(ray.value.kind!=='ray'||movedRay.value.kind!=='ray') throw new Error('Missing ray');
  expect(movedRay.value.from.time).toBeGreaterThan(ray.value.from.time);
  expect(Number(movedRay.value.from.price)).toBeLessThan(Number(ray.value.from.price));
  const deleted=page.waitForResponse(response=>response.url().endsWith('/api/drawings/'+ray.id)&&response.request().method()==='DELETE');
  const [rayX,rayY]=point(.73,.32);
  await page.mouse.click(rayX+12,rayY+16,{button:'right'});
  expect((await deleted).status()).toBe(204);

  const a=point(.36,.34),b=point(.72,.58);
  const trend=await create('Трендовая линия',a,b);
  const endpoint=await move(trend,a,10,-10);
  if(trend.value.kind!=='trend'||endpoint.value.kind!=='trend') throw new Error('Missing trend');
  expect(endpoint.value.from.time).toBeGreaterThan(trend.value.from.time);
  expect(Number(endpoint.value.from.price)).toBeGreaterThan(Number(trend.value.from.price));
  expect(endpoint.value.to).toEqual(trend.value.to);
  const otherEndpoint=await move(endpoint,b,8,7);
  if(otherEndpoint.value.kind!=='trend') throw new Error('Missing trend');
  expect(otherEndpoint.value.from).toEqual(endpoint.value.from);
  expect(otherEndpoint.value.to.time).toBeGreaterThan(endpoint.value.to.time);
  const center=[(a[0]+10+b[0]+8)/2,(a[1]-10+b[1]+7)/2] as const;
  const body=await move(otherEndpoint,center,-12,16);
  if(body.value.kind!=='trend') throw new Error('Missing trend');
  expect(body.value.from.time).toBeLessThan(otherEndpoint.value.from.time);
  expect(Math.abs((body.value.to.time-body.value.from.time)-(otherEndpoint.value.to.time-otherEndpoint.value.from.time))).toBeLessThanOrEqual(2);
  expect(Number(body.value.to.price)-Number(body.value.from.price))
    .toBeCloseTo(Number(otherEndpoint.value.to.price)-Number(otherEndpoint.value.from.price),9);

  const rectangle=await create('Прямоугольник',point(.32,.68),point(.62,.85));
  const movedRectangle=await move(rectangle,point(.47,.76),10,-10);
  if(rectangle.value.kind!=='rectangle'||movedRectangle.value.kind!=='rectangle') throw new Error('Missing rectangle');
  expect(movedRectangle.value.from.time).toBeGreaterThan(rectangle.value.from.time);
  expect(Number(movedRectangle.value.from.price)).toBeGreaterThan(Number(rectangle.value.from.price));
  expect(Math.abs((movedRectangle.value.to.time-movedRectangle.value.from.time)-(rectangle.value.to.time-rectangle.value.from.time)))
    .toBeLessThanOrEqual(2);
  expect(Number(movedRectangle.value.to.price)-Number(movedRectangle.value.from.price))
    .toBeCloseTo(Number(rectangle.value.to.price)-Number(rectangle.value.from.price),9);

  const updatedElsewhere={...movedRectangle,version:movedRectangle.version+1};
  rows.set(movedRectangle.id,updatedElsewhere);
  const [rx,ry]=point(.47,.76);
  const movedCenter=[rx+10,ry-10] as const;
  await page.mouse.move(...movedCenter);
  await page.mouse.down();
  await page.mouse.move(movedCenter[0]+22,movedCenter[1]-25,{steps:5});
  const conflict=page.waitForResponse(response=>response.url().endsWith('/api/drawings/'+movedRectangle.id)&&response.status()===409);
  await page.mouse.up();
  expect((await conflict).request().postDataJSON().expectedVersion).toBe(movedRectangle.version);
  await expect(chart.getByRole('alert')).toHaveText('Конфликт версий');
  const retried=await move(updatedElsewhere,movedCenter,12,-15);
  expect(retried.version).toBe(updatedElsewhere.version+1);
  await expect(chart.getByRole('alert')).toHaveCount(0);
});

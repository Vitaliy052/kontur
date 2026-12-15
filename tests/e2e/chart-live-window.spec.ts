import {expect,test} from '@playwright/test';
import {createHash} from 'node:crypto';
import {profile} from '../../packages/contracts/src/profile.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../packages/contracts/src/time.ts';

const id='binance:usdt-perp:LIVEUSDT';
const start=Date.UTC(2026,11,10,12,0,10);

for(const {downtime,preserve=false,inFlight=false,repeat=false} of [{downtime:0},{downtime:10},{downtime:130},{downtime:130,preserve:true},{downtime:130,preserve:true,inFlight:true},{downtime:130,preserve:true,repeat:true}])test(`single 1m chart retains ${preserve?'paginated history and viewport':'a continuous window'} after ${downtime?downtime+' minutes offline':'four minutes live'}${inFlight?' with an older request pending':''}${repeat?' and a second outage before gap repair':''}`,async({page})=>{
  await page.clock.install({time:start});
  let now=start,offline=false,lastMinuteReply=0;
  const earlierRequests:number[]=[];
  let holdBefore:number|undefined,releaseEarlier:()=>void=()=>{},earlierReplies=0;
  const heldEarlier=new Promise<void>(resolve=>{releaseEarlier=resolve;});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width:1800,height:1100});
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    if(message.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
  }));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,signals:[],sources:{},
        settings:{version:1,effectiveAt:start,value:{...profile,screenerChartDepth:120}},
        workspace:{version:1,value:{pins:[id],size:4,exchanges:['binance']}}}});
      case '/api/chart':{
        if(offline)return route.fulfill({status:503,json:{error:'test exchange outage'}});
        const frame=(url.searchParams.get('frame')??'3m') as ChartFrame;
        if(frame==='1m'&&url.searchParams.has('before'))earlierRequests.push(Number(url.searchParams.get('before')));
        if(frame==='1m'&&Number(url.searchParams.get('before'))===holdBefore)await heldEarlier;
        const length=Number(url.searchParams.get('limit')??120),step=frameMs(frame);
        const end=Number(url.searchParams.get('before'))||frameBucket(now,frame)+step;
        const bars=Array.from({length},(_,i)=>({openAt:end-(length-i)*step,
          open:'100',high:'104',low:'99',close:'102',turnover:'10000',
          final:end-(length-i)*step+step<=now,quality:'complete',revision:0}));
        if(frame==='1m')lastMinuteReply=now;
        await route.fulfill({json:{instrumentId:id,bars,signals:[],oi:[],liq:[],status:'Наблюдение',
          history:{nextBefore:bars[0].openAt,asOf:now}}});
        if(frame==='1m'&&url.searchParams.has('before'))earlierReplies++;
        return;
      }
      case '/api/chart-current':return route.fulfill({status:503,json:{error:'test unavailable'}});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByTestId('signal-card').getByRole('button',{name:/^Развернуть график/}).click();
  const single=page.getByRole('complementary',{name:'График инструмента'});
  await single.getByRole('group',{name:'Таймфрейм раскрытого графика'}).getByRole('button',{name:'1м',exact:true}).click();
  // Count green candle runs in the real canvas, as in chart-preferences.spec.
  // Empty slots from missing candles must not be mistaken for observations.
  const count=()=>single.locator('.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child').evaluate(el=>{
    const canvas=el as HTMLCanvasElement;
    const {width,height}=canvas,data=canvas.getContext('2d')!.getImageData(0,0,width,height).data;
    let maximum=0;
    for(let y=0;y<height;y++){
      let runs=0,previous=false;
      for(let x=0;x<width;x++){
        const i=(y*width+x)*4,green=data[i]===65&&data[i+1]===213&&data[i+2]===167;
        if(green&&!previous)runs++;
        previous=green;
      }
      maximum=Math.max(maximum,runs);
    }
    return maximum;
  });
  await expect.poll(count).toBe(120);
  const canvas=single.locator('.chart-surface tr:first-child > td:nth-child(2) > div > canvas:first-child');
  const pixels=()=>canvas.evaluate(el=>(el as HTMLCanvasElement).toDataURL()).then(value=>createHash('sha256').update(value).digest('hex'));
  let savedView='';
  if(preserve){
    await single.locator('.chart-surface').hover();
    await page.mouse.wheel(0,200);
    await expect.poll(()=>earlierRequests.length).toBe(1);
    await expect.poll(count).toBeGreaterThan(120);
    const box=(await canvas.boundingBox())!;
    await page.mouse.move(box.x+box.width*.3,box.y+box.height*.4);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.8,box.y+box.height*.4,{steps:10});
    await page.mouse.up();
    await page.clock.runFor(200);
    if(inFlight){
      holdBefore=earlierRequests[0]-250*60_000;
      await single.locator('.chart-surface').hover();
      await page.mouse.wheel(0,200);
      await expect.poll(()=>earlierRequests.length).toBe(2);
      await page.clock.runFor(200);
    }
    savedView=await pixels();
  }
  offline=downtime>0;
  if(downtime){
    now=start+downtime*60_000;
    await page.clock.fastForward(downtime*60_000);
  }else for(let minute=1;minute<=4;minute++){
    now=start+minute*60_000;
    await page.clock.fastForward(60_000);
    // Let HTTP completion schedule its next timer before advancing it. A
    // frozen clock otherwise leaves a pending retry outside expect.poll.
    if(!offline)await expect(async()=>{
      await page.clock.fastForward(8100);
      expect(lastMinuteReply).toBe(now);
    }).toPass({timeout:5000,intervals:[100]});
  }
  offline=false;
  // A failed HTTP request may finish after fastForward returns and schedule
  // its retry then. Advance retry ticks while letting those promises settle.
  await expect(async()=>{
    await page.clock.fastForward(8100);
    expect(lastMinuteReply).toBe(now);
  }).toPass({timeout:5000,intervals:[100]});
  if(preserve)await expect.poll(pixels,{message:'the historical candles and viewport must survive recovery'}).toBe(savedView);
  else await expect.poll(count,{message:'the selected window must contain 120 rendered candles without gaps'}).toBe(120);
  if(inFlight){
    releaseEarlier();
    await expect.poll(()=>earlierReplies).toBe(2);
    await expect.poll(pixels,{message:'a late older page must preserve the recovered viewport too'}).toBe(savedView);
  }
  if(repeat){
    offline=true;
    now+=300*60_000;
    await page.clock.fastForward(300*60_000);
    offline=false;
    await expect(async()=>{
      await page.clock.fastForward(8100);
      expect(lastMinuteReply).toBe(now);
    }).toPass({timeout:5000,intervals:[100]});
    await expect.poll(pixels,{message:'a second outage must retain the historical viewport'}).toBe(savedView);
  }
  if(downtime>120){
    // The old archive must not strand the missing interval: zooming out must
    // continue immediately before the recovered window, not before old pages.
    await single.locator('.chart-surface').hover();
    await page.mouse.wheel(0,200);
    const bridgeIndex=preserve?inFlight?2:1:0;
    await expect.poll(()=>earlierRequests[bridgeIndex]).toBe(frameBucket(now,'1m')-119*60_000);
    if(!preserve)await expect.poll(count,{message:'the recovered chart must display the newly paginated candles'}).toBeGreaterThan(120);
    else {
      await expect.poll(()=>earlierReplies).toBe(bridgeIndex+1);
      await single.locator('.chart-surface').hover();
      await page.mouse.wheel(0,200);
      if(repeat){
        // The second outage needs more than one 250-bar page. Reaching the
        // newer known segment must not abandon the still-unfilled first gap.
        await expect.poll(()=>earlierRequests[bridgeIndex+1]).toBe(frameBucket(now,'1m')-369*60_000);
        await expect.poll(()=>earlierReplies).toBe(bridgeIndex+2);
        await page.mouse.wheel(0,200);
      }
      await expect.poll(()=>earlierRequests[bridgeIndex+(repeat?2:1)],{message:'after filling every gap pagination must resume at the oldest saved page'})
        .toBe(earlierRequests[0]-(inFlight?500:250)*60_000);
    }
  }
  expect(errors).toEqual([]);
});

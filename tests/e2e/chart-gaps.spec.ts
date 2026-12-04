import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';

for(const exchange of ['binance','bybit'] as const)test(`3m ${exchange} leaves missing time empty when archive is unavailable`,async({page})=>{
  const at=Date.now(),step=180000,now=Math.floor(at/step)*step,id=exchange+':usdt-perp:GAPUSDT';
  const bars=[89,85,0].map((distance,index)=>({openAt:now-distance*step,open:index===2?'150':'100',high:index===2?'154':'104',
    low:index===2?'149':'99',close:index===2?'153':'103',turnover:'1000',final:index<2,quality:'complete',revision:1,lastTradeAt:now-distance*step+1}));
  const chart={instrumentId:id,bars,signals:[],oi:[],liq:[],status:'Наблюдение'};
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(raw=>{
    const sub=JSON.parse(String(raw));
    if(sub.type==='feed.subscribe')socket.send(JSON.stringify({type:'feed.ready',cursor:0}));
    if(sub.type==='chart.subscribe')socket.send(JSON.stringify({type:'chart.snapshot',generation:sub.generation,chart}));
  }));
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/api/session':return route.fulfill({json:{csrf:'test'}});
      case '/api/bootstrap':return route.fulfill({json:{cursor:0,signals:[],sources:{},settings:{version:1,effectiveAt:0,value:profile},workspace:{version:1,value:{pins:[id],size:9,exchanges:[exchange]}}}});
      case '/api/price-alerts':return route.fulfill({json:{alerts:[],events:[],cursor:0}});
      case '/api/telegram':return route.fulfill({json:{configured:false,connected:false,pending:0,failed:0}});
      case '/api/watchlist':return route.fulfill({json:[{id,exchange,symbol:'GAPUSDT',priceChange24h:10,turnover24h:'20000000',trades24h:1000,volatility24h:20,natr5m:1}]});
      case '/api/chart':return url.searchParams.has('archive')?route.fulfill({status:503,json:{error:'No archive'}}):route.fulfill({json:chart});
      default:return route.fulfill({json:[]});
    }
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Сетка',exact:true}).click();
  await page.getByRole('group',{name:'Таймфрейм сетки'}).getByRole('button',{name:'3м',exact:true}).click();
  const card=page.getByTestId('market-grid-card');
  const plot=card.locator('.chart-surface tr > td:nth-child(2) > div > canvas:first-child').first();
  await expect(plot).toBeVisible();
  const centres=()=>plot.evaluate(canvas=>{
    const node=canvas as HTMLCanvasElement,pixels=node.getContext('2d')!.getImageData(0,0,node.width,node.height).data;
    const counts=new Uint32Array(node.width);
    for(let i=0;i<pixels.length;i+=4)if(pixels[i]===65&&pixels[i+1]===213&&pixels[i+2]===167)counts[i/4%node.width]++;
    const centres:number[]=[];
    for(let x=0;x<counts.length;x++){if(counts[x]<3)continue;const start=x;while(counts[x+1]>=3)x++;centres.push((start+x)/2);}
    return centres;
  });
  await expect.poll(async()=>{const points=await centres();return points.length===3?(points[2]-points[1])/(points[1]-points[0]):0;}).toBeGreaterThan(10);
  await expect(card.getByText('История временно недоступна',{exact:true})).toBeVisible();
  await card.screenshot({path:`output/chart-grid-refinement/gap-${exchange}.png`});
});

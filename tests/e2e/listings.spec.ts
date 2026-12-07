import {expect,test} from '@playwright/test';
import {profile} from '../../packages/contracts/src/profile.ts';
import type {Listing,ListingCalendar} from '../../apps/server/src/listings/store.ts';

const announcement='https://announcements.bybit.com/en-US/article/listing-update--bltabc123/';
const binanceAnnouncement='https://www.binance.com/en/support/announcement/detail/cccccccccccccccccccccccccccccccc';
const spot:Listing={id:'spot',exchange:'binance',market:'spot',symbol:'EXAMPLEUSDT',status:'announced',source:'manual',
  title:'Binance spot listing',url:binanceAnnouncement,announcementId:'cccccccccccccccccccccccccccccccc',
  startsAt:Date.UTC(2026,10,30,22,30),depositsAt:null,publishTime:Date.UTC(2026,10,29),updatedAt:Date.UTC(2026,10,29),version:1};
const perpetual:Listing={...spot,id:'perpetual',exchange:'bybit',market:'perpetual',symbol:'OTHERUSDT',source:'official',
  title:'Bybit futures listing',url:announcement,announcementId:'bltabc123',startsAt:null};

test('shows Moscow trading days and selects upcoming announcements within the active filters',async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async(value:string)=>{Reflect.set(window,'copiedTicker',value);}}}));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/api/session') return route.fulfill({json:{csrf:'test'}});
    if(url.pathname==='/api/bootstrap') return route.fulfill({json:{cursor:0,settings:{version:1,effectiveAt:spot.updatedAt,value:profile},
      workspace:{version:1,value:{pins:[],size:9,exchanges:['binance','bybit']}},sources:{},signals:[],signalAlternatives:[]}});
    if(url.pathname!=='/api/listings') return route.fulfill({json:[]});
    const exchange=url.searchParams.get('exchange');
    const market=url.searchParams.get('market');
    const response:ListingCalendar={
      upcoming:[spot,perpetual].filter(item=>(exchange===null||item.exchange===exchange)&&(market===null||item.market===market)),
      archive:[],hasMoreArchive:false,reviews:[],bybit:{state:'available',lastSuccessAt:spot.updatedAt,lastAttemptAt:spot.updatedAt},
      binance:{state:'available',lastSuccessAt:spot.updatedAt,lastAttemptAt:spot.updatedAt},
    };
    return route.fulfill({json:response});
  });
  await page.routeWebSocket('**/ws',()=>{});
  await page.goto('/');
  await page.getByRole('button',{name:'Листинги',exact:true}).click();

  const calendar=page.getByRole('region',{name:'Календарь листингов',exact:true});
  const details=page.getByRole('region',{name:'Подробности листинга'});
  const sources=page.getByRole('complementary',{name:'Календарь и источники'});
  await expect(calendar.getByRole('button',{name:/^1 декабря 2026/})).toBeVisible();
  await calendar.getByRole('button',{name:/^1 декабря 2026/}).click();
  await expect(details).toContainText('01:30 МСК');
  await expect(details.getByRole('link')).toHaveCount(0);
  await page.getByRole('button',{name:'Без точного времени',exact:true}).click();
  await details.getByRole('button',{name:'Копировать OTHERUSDT',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'copiedTicker'))).toBe('OTHERUSDT');
  await expect(details.getByRole('heading',{name:'OTHERUSDT'})).toBeVisible();
  await expect(details.getByRole('link')).toHaveCount(0);
  await page.getByRole('combobox',{name:'Биржа',exact:true}).click();await page.getByRole('option',{name:'Binance',exact:true}).click();
  await calendar.getByRole('button',{name:/^1 декабря 2026/}).click();
  await expect(details.getByRole('heading',{name:'EXAMPLEUSDT'})).toBeVisible();
  await page.getByRole('combobox',{name:'Рынок',exact:true}).click();await page.getByRole('option',{name:'Фьючерсы',exact:true}).click();
  await expect(page.getByText('Листингов по этим фильтрам пока нет.')).toBeVisible();
  await expect(details.getByRole('heading')).toHaveCount(0);
  await expect(sources.getByText('Как попадают анонсы')).toHaveCount(0);
});

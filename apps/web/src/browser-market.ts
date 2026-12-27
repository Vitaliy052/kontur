// Standalone Vite build. Only public exchange requests leave this browser.
import {binanceBars,binanceCatalog} from '../../server/src/exchanges/binance/normalize.ts';
import {binanceOiHistory} from '../../server/src/exchanges/binance/auxiliary.ts';
import {bybitBars,bybitCatalog,bybitOiHistory} from '../../server/src/exchanges/bybit/normalize.ts';
import {eligible} from '../../server/src/market/universe.ts';
import {natr5m} from '../../server/src/market/instrument-metrics.ts';
import {priceResult,PriceWindow} from '../../server/src/rules/price.ts';
import {type Exchange,type Instrument,instrumentSchema} from '../../../packages/contracts/src/market.ts';
import {exchanges,exchangeNames} from '../../../packages/contracts/src/exchanges.ts';
import {frameBucket,frameMs,type ChartFrame} from '../../../packages/contracts/src/time.ts';
import {profile,settingsSchema,workspaceSchema} from '../../../packages/contracts/src/settings.ts';
import type {Signal} from '../../../packages/contracts/src/wire.ts';
import type {Drawing} from '../../../packages/contracts/src/drawings.ts';
import {storage} from './storage.ts';
import {whileVisible} from './visible-effect.ts';

const binance='https://fapi.binance.com';
const bybit='https://api.bybit.com/v5/market/';
async function get(url:string,signal?:AbortSignal|null){
  const timeout=AbortSignal.timeout(10000);
  const response=await fetch(url,{signal:signal?AbortSignal.any([signal,timeout]):timeout,credentials:'omit'});
  if(!response.ok)throw Error('Биржа не ответила · '+response.status);
  const data=await response.json();
  if(data.retCode)throw Error('Запрос отклонён биржей');
  return data;
}

const catalogues=new Map<Exchange,{at:number;rows:unknown[]}>();
const markets=new Map<Exchange,Instrument[]>();
const pending=new Map<Exchange,Promise<Instrument[]>>();
async function updateMarket(exchange:Exchange){
  const isBinance=exchange==='binance';
  const prior=catalogues.get(exchange);
  const [rows,tickers]=await Promise.all([
    prior&&Date.now()-prior.at<900000?prior.rows:isBinance?
      get(binance+'/fapi/v1/exchangeInfo').then(r=>r.symbols):
      get(bybit+'instruments-info?category=linear&limit=1000').then(r=>r.result.list),
    isBinance?get(binance+'/fapi/v1/ticker/24hr'):get(bybit+'tickers?category=linear').then(r=>r.result.list),
  ]);
  const instruments=(isBinance?binanceCatalog:bybitCatalog)(rows,tickers,Date.now()).filter(i=>Number(i.price)>0);
  if(!instruments.length)throw Error('Нет котировок · '+exchangeNames[exchange]);
  if(prior?.rows!==rows)catalogues.set(exchange,{at:Date.now(),rows});
  markets.set(exchange,instruments);
  return instruments;
}
function market(exchange:Exchange){
  const current=markets.get(exchange);
  if(current?.length&&Date.now()-current[0].updatedAt<3500)return Promise.resolve(current);
  const existing=pending.get(exchange);
  if(existing)return existing;
  const work=updateMarket(exchange).finally(()=>pending.delete(exchange));
  pending.set(exchange,work);
  return work;
}

function read(key:string){
  try{return JSON.parse(storage.getItem('kontur.browser.'+key)??'null');}catch{return null;}
}
function save(key:string,value:unknown){storage.setItem('kontur.browser.'+key,JSON.stringify(value));}
const settings={version:1,effectiveAt:Date.now(),value:settingsSchema.safeParse(read('settings')).data??profile};
const workspace={version:1,value:workspaceSchema.safeParse(read('workspace')).data??{pins:[],size:9,exchanges:[...exchanges]}};
const signals:Signal[]=[];
const rules=['price_fast','drop_fast','price_slow','drop_slow'] as const;
let sequence=0;
export function startScanner(status:(label:string)=>void,notify:(signal:Signal)=>void){
  const previous=new Map<string,Signal>();
  return whileVisible(()=>{
    const windows=new Map<string,{start:number;last:number;prices:PriceWindow}>();
    const available=new Set<Exchange>();
    let stopped=false;
    const timers=new Map<Exchange,ReturnType<typeof setTimeout>>();
    async function scan(exchange:Exchange){
      try{
        const rows=await market(exchange);
        if(stopped)return;
        const config=settings.value;
        const horizon=1000*Math.max(...rules.map(rule=>config[rule].windowSec+config[rule].referenceAgeSec));
        for(const row of rows){
          if(!row.price||!eligible(row,config))continue;
          const at=row.updatedAt;
          let state=windows.get(row.id);
          if(!state||at-state.last>20000){
            state={start:at,last:at,prices:new PriceWindow()};
            windows.set(row.id,state);
          }
          state.last=at;
          state.prices.add(at,row.price,horizon);
          for(const ruleId of rules){
            const rule=config[ruleId],key=row.id+'|'+ruleId;
            const last=previous.get(key);
            if(last&&at-last.marketAt<rule.cooldownSec*1000)continue;
            const evidence=priceResult(state.prices,at,row.price,state.start,rule,ruleId.startsWith('drop'));
            if(!evidence)continue;
            const signal:Signal={id:crypto.randomUUID(),seq:++sequence,instrumentId:row.id,ruleId,episodeKey:key,
              marketAt:at,createdAt:at,receivedAt:at,settingsVersion:settings.version,evidence,
              previousAt:last?.marketAt??null,count24h:(last?.count24h??0)+1};
            previous.set(key,signal);
            signals.unshift(signal);
            if(signals.length>500)signals.pop();
            notify(signal);
          }
        }
        available.add(exchange);
      }catch{available.delete(exchange);}
      if(stopped)return;
      status(available.size===2?'В браузере':available.size?exchangeNames[[...available][0]]:'Нет данных');
      timers.set(exchange,setTimeout(()=>void scan(exchange),available.has(exchange)?4000:15000));
    }
    for(const exchange of exchanges)void scan(exchange);
    return ()=>{stopped=true;timers.forEach(timer=>clearTimeout(timer));};
  });
}

const intervals:Record<ChartFrame,string>={'1m':'1','3m':'3','5m':'5','15m':'15','1h':'60','4h':'240','1d':'D'};
const volatility=new Map<string,number>();
async function history(id:string,query:URLSearchParams,signal?:AbortSignal|null){
  const [venue,,symbol]=instrumentSchema.parse(id).split(':');
  const frame=(query.get('frame')??'3m') as ChartFrame;
  const limit=Math.min(1000,Number(query.get('limit')??3));
  const now=Date.now();
  const before=Number(query.get('before')??query.get('at')??now);
  const end=before-1;
  const cutoff=frameBucket(end,frame)+frameMs(frame);
  const bars=venue==='binance'?
    binanceBars(await get(binance+'/fapi/v1/klines?'+new URLSearchParams({symbol,interval:frame,limit:String(limit),endTime:String(end)}),signal),cutoff,frame,now):
    bybitBars((await get(bybit+'kline?category=linear&'+new URLSearchParams({symbol,interval:intervals[frame],limit:String(limit),end:String(end)}),signal)).result.list,cutoff,frame,now);
  if(frame==='5m'&&bars.length>14){
    const value=natr5m(bars,frameBucket(now,'5m'));
    if(value!==null)volatility.set(id,value);
  }
  return {instrumentId:id,bars,signals:signals.filter(s=>s.instrumentId===id&&s.marketAt<=before),oi:[],liq:[],
    status:'Наблюдение',history:{asOf:before,nextBefore:bars.length===limit?bars[0].openAt:null}};
}

export async function browserRequest(path:string,init?:RequestInit):Promise<unknown>{
  const {pathname,searchParams:q}=new URL(path,location.origin);
  const id=q.get('instrumentId')??'';
  const body=typeof init?.body==='string'?JSON.parse(init.body):undefined;
  const [exchange,,symbol]=id.split(':') as [Exchange,string,string];
  const signal=init?.signal;
  switch(pathname){
    case '/bootstrap':return {settings:{...settings},workspace:{...workspace},signals:[...signals],sources:{},cursor:sequence};
    case '/settings':
      if(!body){
        const value=settingsSchema.safeParse(read('settings')).data;
        if(value&&JSON.stringify(value)!==JSON.stringify(settings.value)){
          settings.value=value;settings.version++;settings.effectiveAt=Date.now();
        }
      }else{
        const result=settingsSchema.safeParse(body.value);
        if(!result.success)throw Error('Проверьте значения полей · '+result.error.issues[0].path.join('.'));
        settings.value=result.data;settings.version++;settings.effectiveAt=Date.now();
        save('settings',settings.value);
      }
      return {...settings};
    case '/workspace':
      if(body){workspace.value=workspaceSchema.parse(body.value);workspace.version++;save('workspace',workspace.value);}
      else{
        const value=workspaceSchema.safeParse(read('workspace')).data;
        if(value&&JSON.stringify(value)!==JSON.stringify(workspace.value)){workspace.value=value;workspace.version++;}
      }
      return {...workspace};
    case '/watchlist':return (await market(q.get('exchange') as Exchange)).map(row=>({...row,
      priceChange24h:row.priceChange24h??null,trades24h:row.trades24h??null,volatility24h:row.volatility24h??null,natr5m:volatility.get(row.id)??null}));
    case '/instruments':return [...markets.values()].flat().filter(i=>i.symbol.includes((q.get('q')??'').toUpperCase()))
      .slice(0,40).map(value=>({value,status:'Наблюдение'}));
    case '/watchlist/instrument':
    case '/instrument-metrics':{
      const row=(await market(exchange)).find(i=>i.id===id);
      return {id,status:row?'trading':'unknown',turnover24h:row?.turnover24h,priceChange24h:row?.priceChange24h,
        natr5m:volatility.get(id)??null,correlationBtc:null,funding:null};
    }
    case '/chart-current':
    case '/chart':return history(id,q,signal);
    case '/chart-oi':{
      instrumentSchema.parse(id);
      const before=Number(q.get('before')??Date.now());
      const params=new URLSearchParams({symbol,endTime:String(before-1),limit:'200'});
      return exchange==='binance'?
        binanceOiHistory(await get(binance+'/futures/data/openInterestHist?period=5m&'+params,signal),symbol,before):
        bybitOiHistory((await get(bybit+'open-interest?category=linear&intervalTime=5min&'+params,signal)).result.list,before);
    }
    case '/price-alerts':return {alerts:[],events:[],cursor:0};
    case '/telegram':return {connected:false};
  }
  if(pathname.startsWith('/signals/')){
    const s=signals.find(item=>item.id===pathname.split('/')[2]);
    if(!s)throw Error('Сигнал недоступен');
    const chart=await history(s.instrumentId,new URLSearchParams({at:String(s.marketAt),limit:'200'}),signal);
    return {context:chart.bars.filter(bar=>bar.openAt+180000<=s.marketAt),panels:{oi:[],liq:[]},episode:null};
  }
  if(pathname==='/drawings'||pathname.startsWith('/drawings/')){
    const drawings:(Drawing&{instrumentId:string})[]=read('drawings')??[];
    if(!body)return drawings.filter(item=>item.instrumentId===id);
    const key=pathname.split('/')[2]??crypto.randomUUID();
    const prior=drawings.find(item=>item.id===key);
    const drawing={id:key,version:(prior?.version??0)+1,instrumentId:prior?.instrumentId??body.instrumentId,value:body.value};
    const next=drawings.filter(item=>item.id!==key);
    if(init?.method!=='DELETE')next.push(drawing);
    save('drawings',next);
    return drawing;
  }
  throw Error('Для этой функции нужен сервер «Контура»');
}

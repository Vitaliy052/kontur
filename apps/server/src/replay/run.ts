import {setTimeout as sleep} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import {binanceTrade} from '../exchanges/binance/normalize.ts';
import type {Engine} from '../market/engine.ts';
import {bucket,instrumentId, intervalMs} from '../../../../packages/contracts/src/market.ts';
import type {Bar} from '../../../../packages/contracts/src/market.ts';
import {replayTrace} from './session.ts';

type Scenario={symbol:string;bars:number;baseline:string;outlier:string;frames:{offset:number;id:string;price:string;quantity:string}[]};
const defaultScenario=new URL('./volume-replay.json',import.meta.url);
export async function runReplay(engine:Engine,options:{symbol?:string;startAt:number;speed:number;path?:string;signal?:AbortSignal}) {
  if(options.path?.endsWith('.ndjson')) {
    await replayTrace(engine,options.path,options.speed,options.signal);
    return;
  }
  const scenario=JSON.parse(await readFile(options.path??defaultScenario,'utf8')) as Scenario;
  if(!(options.speed>0) || !Number.isSafeInteger(options.startAt) || options.startAt!==bucket(options.startAt)) throw Error('Некорректное время или скорость replay');
  const symbol=options.symbol??scenario.symbol;
  const id=instrumentId('binance',symbol);
  const bars:Bar[]=Array.from({length:scenario.bars},(_,i)=>{
    const close=(98+(i%17)*0.2+(i%5)*0.35).toFixed(2);
    const open=(Number(close)+(i%2?0.35:-0.35)).toFixed(2);
    return {openAt:options.startAt-(scenario.bars-i)*intervalMs,open,close,high:(Math.max(+open,+close)+0.35).toFixed(2),
      low:(Math.min(+open,+close)-0.40).toFixed(2),turnover:i===scenario.bars-20?scenario.outlier:scenario.baseline,
      quality:'complete',final:true,revision:0};
  });
  await engine.store.saveBars(id,bars);
  engine.seed(id,bars,options.startAt);
  engine.status('binance',{state:'live',at:options.startAt,active:1,selected:1,ready:1,reason:'Воспроизведение контрольной записи'});
  let previous=0;
  for(const frame of scenario.frames) {
    options.signal?.throwIfAborted();
    if(Number.isFinite(options.speed)) await sleep(Math.max(0,(frame.offset-previous)/options.speed),undefined,{signal:options.signal});
    previous=frame.offset;
    const t=options.startAt+frame.offset;
    const raw=JSON.stringify({data:{e:'aggTrade',s:symbol,p:frame.price,q:frame.quantity,a:frame.id,T:t,st:1}});
    const event=binanceTrade(raw,t+1);
    if(!event) throw Error('Невалидная сделка в replay');
    await engine.trade(event);
  }
}

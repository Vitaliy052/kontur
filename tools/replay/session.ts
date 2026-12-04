import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {once} from 'node:events';
import {dirname} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {barSchema,exchangeSchema,instrumentSchema,timeSchema,tradeSchema} from '../../packages/contracts/src/market.ts';
import type {Bar,Exchange} from '../../packages/contracts/src/market.ts';
import {settingsSchema} from '../../packages/contracts/src/settings.ts';
import type {SettingsVersion} from '../../packages/contracts/src/settings.ts';
import type {OiPoint} from '../../packages/contracts/src/wire.ts';
import type {MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';
import type {Engine} from '../../apps/server/src/market/engine.ts';
import {z} from 'zod';

type Row =
  | {kind:'profile';at:number;settings:SettingsVersion}
  | {kind:'seed';at:number;id:string;observedAt:number;bars:Bar[];oi:OiPoint[];scanning:boolean}
  | {kind:'gap';at:number;exchange:Exchange;ids?:string[];scope?:'liq'}
  | {kind:'repair';at:number;id:string;bars:Bar[]}
  | {kind:'oi-history';at:number;id:string;oi:OiPoint[]}
  | {kind:'tick';at:number}
  | {kind:'input';at:number;event:MarketObservation}
  | {kind:'finish';at:number;reason:'limit'|'shutdown'};
const oiPoint=z.object({time:timeSchema,base:z.string().regex(/^\d+(\.\d+)?$/),
  mark:z.string().regex(/^\d+(\.\d+)?$/).nullable(),markAt:timeSchema.nullable()});
const baseEvent=z.object({instrumentId:instrumentSchema,eventAt:timeSchema,receivedAt:timeSchema});
const observation=z.union([tradeSchema,
  baseEvent.extend({kind:z.literal('oi'),point:oiPoint}),
  baseEvent.extend({kind:z.literal('mark'),price:z.string().regex(/^\d+(\.\d+)?$/)}),
  baseEvent.extend({kind:z.literal('liquidation'),point:z.object({time:timeSchema,long:z.string().regex(/^\d+(\.\d+)?$/),
    short:z.string().regex(/^\d+(\.\d+)?$/)}),priceBasis:z.enum(['execution','bankruptcy']).optional()}),
]);
const rowSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('profile'),at:timeSchema,settings:z.object({version:z.number().int().positive(),effectiveAt:timeSchema,value:settingsSchema.strip()})}),
  z.object({kind:z.literal('seed'),at:timeSchema,id:instrumentSchema,observedAt:timeSchema,bars:z.array(barSchema).max(500),oi:z.array(oiPoint).max(20000),scanning:z.boolean()}),
  // Old market recordings may still contain rows for the removed scanner.
  z.object({kind:z.literal('formation-history'),at:timeSchema}),
  z.object({kind:z.literal('gap'),at:timeSchema,exchange:exchangeSchema,ids:z.array(instrumentSchema).optional(),scope:z.literal('liq').optional()}),
  z.object({kind:z.literal('repair'),at:timeSchema,id:instrumentSchema,bars:z.array(barSchema).max(500)}),
  z.object({kind:z.literal('oi-history'),at:timeSchema,id:instrumentSchema,oi:z.array(oiPoint).max(20000)}),
  z.object({kind:z.literal('tick'),at:timeSchema}),
  z.object({kind:z.literal('input'),at:timeSchema,event:observation}),
  z.object({kind:z.literal('finish'),at:timeSchema,reason:z.enum(['limit','shutdown'])}),
]);

export type Trace={write(row:Row):void;close():Promise<void>};
export async function createTrace(path:string,maxBytes=256*1024*1024):Promise<Trace> {
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1024) throw Error('Некорректный лимит записи рынка');
  await mkdir(dirname(path),{recursive:true});
  const stream=createWriteStream(path,{flags:'wx',mode:0o600});
  await once(stream,'open');
  let written=0;
  let stopped=false;
  const finished=new Promise<void>(resolve=>stream.once('close',resolve));
  stream.on('error',error=>{stopped=true;console.error('Запись рынка:',error.message);});
  function stop(reason:'limit'|'shutdown'){
    if(stopped) return;
    stopped=true;
    stream.end(JSON.stringify({kind:'finish',at:Date.now(),reason})+'\n');
    if(reason==='limit') console.warn('Запись рынка достигла лимита файла или очереди');
  }
  return {
    write(row) {
      if(stopped) return;
      const line=JSON.stringify(row)+'\n';
      const bytes=Buffer.byteLength(line);
      if(written+bytes+256>maxBytes||stream.writableLength>1024*1024) return stop('limit');
      written+=bytes;
      stream.write(line);
    },
    async close(){stop('shutdown');await finished;},
  };
}

export async function replayTrace(engine:Engine,path:string,speed:number,signal?:AbortSignal) {
  if(!(speed>0)) throw Error('Скорость replay должна быть положительной');
  const stream=createReadStream(path,{encoding:'utf8',signal});
  const lines=createInterface({input:stream,crlfDelay:Infinity});
  const versions=new Map<number,number>();
  let previous:number|undefined;
  let lineNo=0;
  let ended=false;
  try {
    for await(const line of lines) {
      lineNo++;
      signal?.throwIfAborted();
      if(line.length>5*1024*1024) throw Error('Превышен лимит строки записи');
      const row=rowSchema.parse(JSON.parse(line)) as Row|{kind:'formation-history';at:number};
      if(lineNo===1&&row.kind!=='profile') throw Error('Запись должна начинаться с профиля');
      if(row.kind==='formation-history') continue;
      if(previous!==undefined&&Number.isFinite(speed)) await sleep(Math.max(0,(row.at-previous)/speed),undefined,{signal});
      previous=row.at;
      if(row.kind==='profile') {
        // Local DB versions belong to this replay. Never overwrite the record's evidence.
        let version=versions.get(row.settings.version);
        if(version===undefined) {
          if(lineNo===1&&isDeepStrictEqual(engine.settings.value,row.settings.value)) version=engine.settings.version;
          else {
            const saved=await engine.saveSettings(engine.settings.version,row.settings.value);
            if(!saved) throw Error('Конфликт версии профиля replay');
            version=saved.version;
          }
          versions.set(row.settings.version,version);
        }
      } else if(row.kind==='seed') {
        await engine.store.saveBars(row.id,row.bars);
        await engine.seedLive(row.id,row.bars,row.observedAt,row.oi);
        engine.setScanning(row.id,row.scanning);
        engine.announceSeed(row.id,row.observedAt);
        const exchange=row.id.split(':')[0] as Exchange;
        engine.status(exchange,{state:'live',at:row.at,active:1,selected:1,ready:0,reason:'Повтор живой записи'});
      } else if(row.kind==='gap') {
        if(row.scope==='liq') await engine.resetLiquidations(row.exchange,row.at,row.ids??[]);
        else engine.reset(row.exchange,row.at,row.ids);
      }
      else if(row.kind==='repair') await engine.restoreBars(row.id,row.bars,row.at);
      else if(row.kind==='oi-history') await engine.mergeOiHistory(row.id,row.oi);
      else if(row.kind==='tick') await engine.maintenance(row.at,true);
      else if(row.kind==='input') await engine.observe(row.event);
      else {ended=true;break;}
    }
    if(!ended) throw Error('Запись не завершена, последний интервал может быть неполным');
    await engine.maintenance(previous??0,false);
  } catch(error) {
    throw Error('Запись рынка, строка '+lineNo,{cause:error});
  } finally {lines.close();stream.destroy();}
}

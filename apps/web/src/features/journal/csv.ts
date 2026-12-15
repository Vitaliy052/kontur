import {Decimal} from 'decimal.js';
import {symbolSchema} from '../../../../../packages/contracts/src/market.ts';
import type {Trade} from './journal.ts';

export const template='exchange,symbol,side,openedAt,closedAt,entry,exit,qty,fees,funding,id';
const parseAt=(text:string)=>{
  if(/^\d{10}(\d{3})?$/.test(text))return Number(text)*(text.length===10?1000:1);
  if(!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(text)||
    new Date(text.slice(0,10)+'T00:00:00Z').toJSON()?.slice(0,10)!==text.slice(0,10))return NaN;
  return Date.parse(text.replace(' ','T'));
};
function fields(line:string,separator:string) {
  // The format contains only scalar fields. Quotes around individual values are allowed.
  return line.split(separator).map(field=>field.trim().replace(/^"([^"]*)"$/,'$1').trim());
}
export function readCsv(csv:string):Trade[] {
  const [header,...lines]=csv.trim().split(/\r?\n/);
  const separator=header.includes(';')?';':',';
  const columns=fields(header,separator);
  if(template.split(',').slice(0,-1).some(name=>!columns.includes(name))||new Set(columns).size!==columns.length)
    throw Error('Проверьте заголовок CSV. Скачайте шаблон, чтобы сверить названия колонок.');
  if(!lines.length||lines.length>5000)throw Error('Ожидается от 1 до 5000 строк со сделками.');
  const trades:Trade[]=[];
  for(const [index,line] of lines.entries()) {
    if(!line.trim())continue;
    const values=fields(line,separator);
    const row=Object.fromEntries(columns.map((key,i)=>[key,values[i]??'']));
    const error=(field:string)=>Error('Строка '+(index+2)+'. Проверьте '+field+'.');
    if(values.length!==columns.length)throw error('число колонок');
    const exchange=row.exchange.toLowerCase(),side=row.side.toLowerCase(),symbol=row.symbol.toUpperCase();
    if(exchange!=='bybit'&&exchange!=='binance'&&exchange!=='okx')throw error('exchange');
    if(!symbolSchema.safeParse(symbol).success||!symbol.endsWith('USDT')||symbol.length<=4)throw error('symbol');
    if(side!=='long'&&side!=='short')throw error('side');
    const openedAt=parseAt(row.openedAt),closedAt=parseAt(row.closedAt);
    if(!Number.isFinite(openedAt+closedAt)||openedAt>closedAt||openedAt<0)throw error('дату входа и выхода, включая часовой пояс');
    const numeric=(key:string,positive=false)=>{
      const value=row[key].replace(',','.');
      if(!/^-?\d{1,18}(\.\d{1,18})?$/.test(value)||positive&&Number(value)<=0)throw error(key);
      return new Decimal(value);
    };
    const entry=numeric('entry',true),exit=numeric('exit',true),qty=numeric('qty',true),fees=numeric('fees'),funding=numeric('funding');
    const gross=exit.minus(entry).mul(qty).mul(side==='long'?1:-1);
    const id=JSON.stringify([exchange,row.id||[symbol,side,openedAt,closedAt,+entry,+exit,+qty]]);
    trades.push({accountId:'csv',exchange,id,side,symbol,openedAt,closedAt,entry:+entry,exit:+exit,qty:+qty,fees:+fees,
      funding:+funding,gross:+gross,pnl:+gross.minus(fees).plus(funding),fills:[]});
  }
  if(!trades.length)throw Error('В файле нет сделок.');
  return trades;
}
export function mergeCsv(previous:Trade[],incoming:Trade[]) {
  const merged=new Map(previous.map(t=>[t.id,t]));
  for(const t of incoming){
    const old=merged.get(t.id);
    if(old&&(Object.keys(t) as (keyof Trade)[]).some(k=>k!=='fills'&&old[k]!==t[k]))throw Error('Конфликт ID. Укажите уникальные ID для разных сделок.');
    merged.set(t.id,t);
  }
  return [...merged.values()];
}

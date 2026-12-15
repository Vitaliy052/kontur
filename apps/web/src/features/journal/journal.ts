import {Decimal} from 'decimal.js';
import type {JournalTrade} from '../../../../../packages/contracts/src/journal.ts';
import type {Signal} from '../../../../../packages/contracts/src/wire.ts';
import {listingDayKey} from '../listings/listing-agenda.ts';

export type Trade=JournalTrade;
export type Link=Pick<Signal,'id'|'marketAt'|'instrumentId'|'ruleId'>;
export type Memo={note:string;tags:string[];link?:Link};
export type Period={from:string;to:string};
export const dayKey=listingDayKey;
export const dateOf=(key:string)=>new Date(key+'T12:00:00Z');
export const shiftDay=(key:string,days:number)=>new Date(+dateOf(key)+days*86400000).toISOString().slice(0,10);
export const monday=(key:string)=>shiftDay(key,-((dateOf(key).getUTCDay()+6)%7));
export const monthPeriod=(month:string):Period=>{
  const from=month+'-01';
  return {from,to:shiftDay(shiftDay(from,31).slice(0,7)+'-01',-1)};
};
export const shortDate=(key:string)=>key.split('-').reverse().join('.');
const timeFormat=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'medium',timeZone:'Europe/Moscow'});
export const time=(at:number)=>timeFormat.format(at);
const number=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const tiny=new Intl.NumberFormat('ru-RU',{maximumSignificantDigits:3});
export const fmt=(n:number)=>Math.abs(n)<.01?tiny.format(n):number.format(n);
export const signed=(n:number)=>(n>0?'+':'')+fmt(n);
export const amount=(n:number,deposit:number)=>deposit>0?signed(100*n/deposit)+'%':signed(n);
export const tone=(n:number)=>n>0?'j-up':n<0?'j-down':'';
export const direction=(t:Trade)=>t.side==='long'?'Лонг':'Шорт';
export function duration(ms:number) {
  const s=Math.floor(ms/1000);
  return s<60?s+' с':s<3600?Math.floor(s/60)+' мин '+s%60+' с':s<86400?Math.floor(s/3600)+' ч '+Math.floor(s/60)%60+' мин':Math.floor(s/86400)+' д '+Math.floor(s/3600)%24+' ч';
}
export const tradeKey=(trade:Trade)=>JSON.stringify([trade.accountId,trade.id]);
export const instrument=(trade:Trade)=>trade.exchange+':usdt-perp:'+trade.symbol;
export function candidates(trade:Trade,signals:readonly Signal[]) {
  return signals.filter(s=>s.instrumentId===instrument(trade)&&s.marketAt<=trade.openedAt&&s.marketAt>=trade.openedAt-3600000)
    .sort((a,b)=>b.marketAt-a.marketAt);
}
export function inPeriod(t:Trade,p:Period) {
  const key=dayKey(t.closedAt??t.openedAt);
  return (!p.from||key>=p.from)&&(!p.to||key<=p.to);
}
export const volume=(t:Trade)=>t.entry*t.qty;
const ratio=(a:number,b:number)=>b?a/b:a>0?Infinity:null;
export const showRatio=(x:number|null)=>x===null?'—':fmt(x);
export function summarize(rows:readonly Trade[]) {
  const trades=rows.filter(t=>t.closedAt!==null).sort((a,b)=>a.closedAt!-b.closedAt!);
  const count=trades.length;
  let pnl=0,wins=0,losses=0,positive=0,negative=0,peak=0,drawdown=0,fees=0,funding=0,gross=0,held=0,longs=0,total=0,maxVolume=0;
  const curve=trades.map(t=>{
    if(t.pnl>0){wins++;positive+=t.pnl;}
    if(t.pnl<0){losses++;negative-=t.pnl;}
    if(t.side==='long')longs++;
    held+=t.closedAt!-t.openedAt;
    // Decimal cancellation matters for zero-result days and streaks.
    pnl=+new Decimal(pnl).plus(t.pnl);
    peak=Math.max(peak,pnl);drawdown=Math.max(drawdown,+new Decimal(peak).minus(pnl));
    fees=+new Decimal(fees).plus(t.fees);funding=+new Decimal(funding).plus(t.funding);gross=+new Decimal(gross).plus(t.gross);
    total+=volume(t);maxVolume=Math.max(maxVolume,volume(t));
    return {at:t.closedAt!,pnl,fees,drawdown:pnl-peak};
  });
  const average=(n:number,d=count)=>d?n/d:0;
  const avgWin=average(positive,wins),avgLoss=average(negative,losses);
  return {trades,count,pnl,fees,funding,gross,curve,drawdown,wins,losses,longs,total,maxVolume,
    winrate:average(wins*100),expectancy:average(pnl),held:average(held),avgWin,avgLoss,
    payoff:losses&&wins?avgWin/avgLoss:null,recovery:ratio(pnl,drawdown),factor:ratio(positive,negative),
    best:trades.filter(t=>t.pnl>0).sort((a,b)=>b.pnl-a.pnl).slice(0,5),
    worst:trades.filter(t=>t.pnl<0).sort((a,b)=>a.pnl-b.pnl).slice(0,5)};
}
export type Summary=ReturnType<typeof summarize>;
export const byDay=(rows:Trade[])=>Object.groupBy(rows,t=>dayKey(t.closedAt!));
export function dailyStats(trades:Trade[]) {
  const days=Object.entries(byDay(trades)).map(([key,rows])=>({key,...summarize(rows!)})).sort((a,b)=>a.key.localeCompare(b.key));
  let green=0,red=0,w=0,l=0,bestRun=0,worstRun=0;
  for(const d of days){
    if(d.pnl>0)green++;
    if(d.pnl<0)red++;
    w=d.pnl>0?w+1:0;l=d.pnl<0?l+1:0;
    bestRun=Math.max(w,bestRun);worstRun=Math.max(l,worstRun);
  }
  const sorted=[...days].sort((a,b)=>a.pnl-b.pnl);
  return {days,green,red,bestRun,worstRun,best:sorted.at(-1),worst:sorted[0],active:[...days].sort((a,b)=>b.count-a.count)[0]};
}

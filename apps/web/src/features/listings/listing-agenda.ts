import {exchanges,isExchange} from '../../../../../packages/contracts/src/exchanges.ts';
import type {Listing} from '../../../../../packages/contracts/src/listings.ts';

export const listingTimeZone='Europe/Moscow';
export function compareListingDayEvents(a:Listing,b:Listing):number {
  const priority=(item:Listing)=>isExchange(item.exchange)?exchanges.indexOf(item.exchange):exchanges.length;
  return priority(a)-priority(b)||(a.startsAt??Infinity)-(b.startsAt??Infinity)||a.symbol.localeCompare(b.symbol)||a.id.localeCompare(b.id);
}
export function listingDisplayStatus(item:Pick<Listing,'startsAt'|'status'>,now:number):Listing['status'] {
  return item.status==='announced'&&item.startsAt!==null&&item.startsAt<=now?'launched':item.status;
}
const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:listingTimeZone,year:'numeric',month:'2-digit',day:'2-digit'});
export function listingDayKey(at:number):string {
  const parts=dayFormat.formatToParts(at);
  return ['year','month','day'].map(type=>parts.find(p=>p.type===type)!.value).join('-');
}
export function shiftListingMonth(month:string,step:number):string {
  const [year,index]=month.split('-').map(Number);
  return new Date(Date.UTC(year,index-1+step,1)).toISOString().slice(0,7);
}
export function calendarCells(month:string):{key:string;day:number;inMonth:boolean}[] {
  const [year,index]=month.split('-').map(Number),first=new Date(Date.UTC(year,index-1,1));
  const offset=(first.getUTCDay()+6)%7,length=new Date(Date.UTC(year,index,0)).getUTCDate();
  return Array.from({length:Math.ceil((offset+length)/7)*7},(_,i)=>{
    const date=new Date(Date.UTC(year,index-1,i-offset+1)),key=date.toISOString().slice(0,10);
    return {key,day:date.getUTCDate(),inMonth:key.startsWith(month)};
  });
}
export function listingCountdown(item:Pick<Listing,'startsAt'|'status'>,now:number):string {
  if(item.status==='cancelled')return 'Отменён';
  if(item.status==='launched')return 'Торги открыты';
  if(item.startsAt===null)return 'Время уточняется';
  if(item.status==='postponed'&&item.startsAt<=now)return 'Перенесён';
  if(item.startsAt<=now)return 'Торги начались';
  const minutes=Math.floor((item.startsAt-now)/60_000),hours=Math.floor(minutes/60),days=Math.floor(hours/24);
  if(days)return `Через ${days} д ${hours%24} ч`;
  if(hours)return `Через ${hours} ч${minutes%60?` ${minutes%60} мин`:''}`;
  return minutes?`Через ${minutes} мин`:'Меньше минуты';
}

export const marketLabel={spot:'Спот',perpetual:'Фьючерсы'};
export const statusLabel={announced:'Запланирован',postponed:'Перенесён',cancelled:'Отменён',launched:'Торги открыты'};

import {extraAnnouncementUrl} from './venues.ts';
import type {ListingExchange} from './venues.ts';
export type {ListingExchange} from './venues.ts';
export type ListingMarket = 'spot'|'perpetual';
export type ListingStatus = 'announced'|'postponed'|'cancelled'|'launched';
export type ListingTerms = {
  market:ListingMarket; symbol:string; startsAt:number|null; depositsAt:number|null; status:ListingStatus;
};
export type Announcement = {id:string; url:string; title:string; publishTime:number|null};
export type ImportResult = {announcement:Announcement; events:ListingTerms[]; review:string|null};

export function officialAnnouncementUrl(exchange:ListingExchange,value:string) {
  const url=URL.parse(value);
  if(!url || url.protocol!=='https:' || url.username || url.password || url.port) return null;
  if(exchange!=='binance'&&exchange!=='bybit')return extraAnnouncementUrl(exchange,url);
  const bybit=exchange==='bybit';
  const trustedHost=bybit ? url.hostname==='announcements.bybit.com' : ['www.binance.com','binance.com'].includes(url.hostname);
  if(!trustedHost) return null;
  const article=bybit
    ? /^\/[a-z]{2}(?:-[a-z]{2})?\/article\/(?:[a-z0-9._~-]|%[a-f0-9]{2})+-((?:art|blt)[a-f0-9]+)\/?$/i
    : /^\/[a-z]{2}(?:-[a-z0-9-]+)?\/support\/announcement\/(?:detail\/([a-f0-9]{32})|[a-z0-9-]+-([a-f0-9]{32}))\/?$/i;
  const match=article.exec(url.pathname);
  if(!match) return null;
  url.search='';
  url.hash='';
  return {id:(match[1]??match[2]).toLowerCase(),url:url.href};
}

export function listingSymbol(market:ListingMarket,value:string) {
  const symbol=value.trim().toUpperCase();
  return /^(?=.*[A-Z])[A-Z0-9]{2,40}$/.test(symbol) ? symbol :
    market==='spot' && /^[A-Z0-9]{1,20}\/[A-Z0-9]{2,12}$/.test(symbol) ? symbol.replace('/','') : null;
}

const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const multipleUtc=(text:string)=>(text.match(/\bUTC\b|(?<=:\d{2})Z\b/gi)?.length??0)>1;
function explicitUtc(text:string,atStart=false):number|null {
  if(multipleUtc(text)) return null;
  const iso=/\b(20\d{2})-(\d{2})-(\d{2})(?:T|\s+)(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:UTC\b(?!\s*[+-]\s*\d)|\(UTC\)|Z\b)/i.exec(text);
  const english=/\b([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(20\d{2}),?\s+(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*(am|pm)?\s*(?:UTC\b(?!\s*[+-]\s*\d)|\(UTC\))/i.exec(text);
  if((!iso&&!english)||(atStart&&(iso??english)?.index!==0)) return null;
  const year=Number(iso?.[1]??english?.[3]);
  const month=iso?Number(iso[2])-1:months.indexOf(english![1].slice(0,3).toLowerCase());
  const day=Number(iso?.[3]??english?.[2]);
  let hour=Number(iso?.[4]??english?.[4]);
  const minute=Number(iso?.[5]??english?.[5]??0);
  const second=Number(iso?.[6]??english?.[6]??0);
  const halfDay=english?.[7]?.toLowerCase();
  if(halfDay) {
    if(hour<1||hour>12) return null;
    hour=hour%12+(halfDay==='pm'?12:0);
  }
  if(month<0||month>11||day<1||hour>23||minute>59||second>59) return null;
  const at=Date.UTC(year,month,day,hour,minute,second);
  return new Date(at).getUTCDate()===day ? at : null;
}

function articleLines(html:string) {
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style|noscript|head|nav|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'')
    .replace(/<\/?(?:article|main|section|div|p|h[1-6]|li|tr|br)\b[^>]*>/gi,'\n')
    .replace(/<\/(?:td|th)>/gi,' | ')
    .replace(/<[^>]+>/g,'')
    .replace(/&#(x[\da-f]+|\d+);/gi,(_match,value:string)=>{
      const code=value[0].toLowerCase()==='x'?parseInt(value.slice(1),16):Number(value);
      return code>0&&code<=0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&nbsp;|&thinsp;/gi,' ').replace(/&amp;/gi,'&')
    .split(/[\r\n]+/).map(line=>line.replace(/\s+/g,' ').trim()).filter(Boolean);
}

const pairs=/\b([A-Z0-9]{1,20})\s*\/\s*(USDT|USDC|BTC|ETH|EUR|BRL|TRY|USD)\b/g;
const contractSymbol='[A-Z0-9]{1,35}(?:USDT|USDC|USD)';
const contract='('+contractSymbol+')';
const contracts=new RegExp('\\b'+contract+'\\b(?=\\s+(?:(?:USDT|USDC|Inverse)\\s+)?(?:TradFi\\s+)?Perpetual(?:s| Contract(?:s)?)?)','gi');
const contractTable=new RegExp('^(?:(?:USDT|USDC|Inverse) )?Perpetual Contract\\s*\\|\\s*'+contract+'\\b','i');
const scheduledContracts=new RegExp('\\b(?:will list|listing of|will launch)\\s+(?:the\\s+)?('+
  contractSymbol+'(?:(?:,\\s*(?:and\\s+)?|\\s+and\\s+)'+contractSymbol+')*)\\s+(?:on Bybit\\s+)?'+
  '(?:(?:USDT|USDC|TradFi|Inverse)\\s+)?Perpetual(?:s| Contracts?)?\\s+(?:on|at)\\s+','i');
function scheduledBybitContracts(line:string) {
  const match=scheduledContracts.exec(line);
  if(!match) return null;
  const names:string[]=match[1].toUpperCase().match(new RegExp(contractSymbol,'g'))??[];
  return {names,after:line.slice(match.index+match[0].length)};
}
const explicitContractOpen=new RegExp('\\bhas listed\\s+(?:the\\s+)?'+contract+'\\s+[^.]*?Perpetual\\b','i');
const statusChange=/\b(?:has been|is) (postponed|rescheduled|cancelled|canceled)\b/i;
const futureStatusChange=/\bwill (postpone|reschedule|cancel) (?:the |its )?(?:spot )?listing\b/i;
const indexStatusChange=/^\s*\[(postponed|rescheduled|cancelled|canceled)\]|\b(postponement|rescheduling|cancellation) of (?:the )?(?:spot )?listing\b|\b(?:listing|perpetual contract) (postponed|rescheduled|cancelled|canceled)\b/i;
const listingContext=/\b(?:list(?:s|ed|ing)?|launch(?:es|ed|ing)?|open(?:s|ing)?)\b/i;
const spotSchedule=/^(?:[A-Z0-9]{1,20}(?:\s*\/\s*USDT)?\s+(?:Spot )?(?:Listing|Trading)\s*:\s*|.*?\b(?:trading (?:starts|opens)|will (?:be listed|open for trading))(?:\s+on (?:Bybit )?Spot)?(?:\s+on|\s+at)?\s+|.*?\b(?:to|will) list\b[^.;]*?\bon (?:Bybit )?Spot\s+(?:on|at)\s+)/i;
const summarySentences=/(?<!\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))(?<=[.!?])\s+(?=[A-Z])/i;

export function isBybitListingTitle(title:string) {
  return /\b(?:listing|to list|will list|will launch|new spot trading pair)\b/i.test(title) &&
    !/\b(?:delisting|from listing|convert\w* .*pre-market|change (?:in )?(?:tick|order|leverage))\b/i.test(title);
}

type BybitMeta={url:string;title:string;publishTime?:number;description?:string};

export function normalizeBybitIndex(meta:BybitMeta):ImportResult {
  const lines=articleLines(meta.description??'').flatMap(line=>line.split(summarySentences));
  return normalizeBybitLines(meta,lines,true);
}

export function normalizeBybit(meta:BybitMeta,html:string):ImportResult {
  return normalizeBybitLines(meta,articleLines(html),false);
}

function normalizeBybitLines(meta:BybitMeta,lines:string[],indexOnly:boolean):ImportResult {
  const official=officialAnnouncementUrl('bybit',meta.url);
  if(!official) throw Error('Некорректная ссылка на анонс Bybit');
  const announcement={...official,title:meta.title,publishTime:meta.publishTime??null};
  const content=[meta.title,...lines];
  const symbols=new Map<string,{market:ListingMarket;symbol:string;base:string}>();
  const add=(market:ListingMarket,symbol:string,base=symbol)=>{
    if(!indexOnly||symbol.endsWith('USDT')) symbols.set(market+':'+symbol,{market,symbol,base});
  };
  for(const line of content) {
    if(/\b(?:new spot trading pairs?|spot trading pairs? to be listed)\b/i.test(line) ||
      (/\bspot\b/i.test(line)&&listingContext.test(line))) {
      for(const hit of line.matchAll(pairs)) add('spot',hit[1]+hit[2],hit[1]);
    }
    if(listingContext.test(line)) {
      for(const name of scheduledBybitContracts(line)?.names??[]) add('perpetual',name);
      for(const hit of line.matchAll(contracts)) add('perpetual',hit[1].toUpperCase());
    }
    const table=contractTable.exec(line);
    if(table) add('perpetual',table[1].toUpperCase());
  }
  let review:string|null=symbols.size ? null : 'Не удалось однозначно извлечь рынок и торговую пару';
  const events:ListingTerms[]=[];
  for(const {market,symbol,base} of symbols.values()) {
    const trade=new Set<number>();
    const deposits=new Set<number>();
    const replacements=new Set<number>();
    const changes=new Set<ListingStatus>();
    let open=false;
    for(const line of content) {
      const spotPairs=[...line.matchAll(pairs)];
      const explicitSpot=spotPairs.some(hit=>hit[1]+hit[2]===symbol);
      const namesContract=new RegExp('\\b'+symbol+'\\b','i').test(line) && /\bperpetual\b/i.test(line);
      const labeledSpot=line.match(/^([A-Z0-9]{1,20})\s+(?:(?:Spot\s+)?(?:Listing|Deposits?)|Spot Trading)\s*:/i);
      const applies=market==='spot' ? explicitSpot||labeledSpot?.[1].toUpperCase()===base : namesContract;
      const at=explicitUtc(line);
      const change=statusChange.exec(line)??futureStatusChange.exec(line)??(indexOnly?indexStatusChange.exec(line):null);
      if(applies&&change&&listingContext.test(line)) {
        changes.add(/^cancel/i.test(change[1]??change[2]??change[3])?'cancelled':'postponed');
        const newDate=/\b(?:postponed|rescheduled) to\s+(.+)/i.exec(line);
        const movedAt=newDate?explicitUtc(newDate[1]):null;
        if(movedAt!==null) replacements.add(movedAt);
        if(newDate&&movedAt===null) review='Время переноса требует сверки с анонсом';
        continue;
      }
      if(applies&&multipleUtc(line)&&listingContext.test(line)) review='В анонсе указано несколько вариантов времени';
      if(market==='spot'&&applies) {
        if(indexOnly) {
          const schedule=spotSchedule.exec(line);
          if(schedule&&spotPairs.length<=1&&!multipleUtc(line)) {
            const startsAt=explicitUtc(line.slice(schedule[0].length),true);
            if(startsAt!==null) trade.add(startsAt);
          }
        } else if(at!==null) {
          if(/^[A-Z0-9]{1,20}\s+Deposits?\s*:/i.test(line)) deposits.add(at);
          if(/^[A-Z0-9]{1,20}(?:\s*\/\s*[A-Z0-9]{2,12})?\s+(?:Spot )?(?:Listing|Trading)\s*:/i.test(line)||
            (explicitSpot&&/\b(?:trading (?:starts|opens)|will (?:be listed|open for trading))\b/i.test(line))) trade.add(at);
        }
      }
      if(market==='perpetual') {
        const schedule=scheduledBybitContracts(line);
        if(schedule?.names.includes(symbol)) {
          const startsAt=indexOnly&&!multipleUtc(line)?explicitUtc(schedule.after,true):at;
          if(startsAt!==null) trade.add(startsAt);
        }
        if(explicitContractOpen.exec(line)?.[1].toUpperCase()===symbol&&(indexOnly||/\btrading is now open\b/i.test(line))) open=true;
      }
    }
    if(changes.has('postponed')&&symbols.size===1) {
      for(const line of lines.filter(value=>/^New Listing Date\s*:/i.test(value))) {
        const at=explicitUtc(line);
        if(at!==null) replacements.add(at);
        else review='Время переноса требует сверки с анонсом';
      }
    }
    const genericChange=indexOnly ? content.some(line=>listingContext.test(line)&&
      (statusChange.test(line)||futureStatusChange.test(line)||indexStatusChange.test(line))) :
      lines.some(line=>/^(?:\[?update\]?\s*:?\s*)?(?:the )?listing (?:has been|is) (?:postponed|rescheduled|cancelled|canceled)\b/i.test(line));
    if(changes.size===0&&genericChange) {
      review='Условия изменения листинга требуют сверки с анонсом';
      continue;
    }
    if(changes.size>1) {
      review='В анонсе указаны противоречивые статусы листинга';
      continue;
    }
    const status=changes.values().next().value??(open?'launched':'announced');
    const selected=status==='postponed'?replacements:trade;
    if(selected.size>1||deposits.size>1) review='В анонсе указано несколько вариантов времени';
    events.push({market,symbol,startsAt:status!=='cancelled'&&selected.size===1?[...selected][0]:null,
      depositsAt:deposits.size===1?[...deposits][0]:null,status});
  }
  return {announcement,events,review};
}

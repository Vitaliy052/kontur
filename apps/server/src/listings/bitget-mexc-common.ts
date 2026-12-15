import type {ImportResult,ListingTerms} from './normalize.ts';
import {listingFetch} from '../exchanges/rest.ts';

export type VenueImport=ImportResult&{articleUnavailable?:boolean};
export function decode(value:string) {
  return value.replace(/&#(x[\da-f]+|\d+);/gi,(_,code:string)=>{
    const n=code[0].toLowerCase()==='x'?parseInt(code.slice(1),16):Number(code);
    return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';
  }).replace(/&quot;/gi,'"').replace(/&apos;|&#39;/gi,"'").replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
    .replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&');
}
export function plain(value:string) {
  return decode(value.replace(/<(script|style|head|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
    .replace(/<[^>]+>/g,' ')).replace(/\s+/g,' ').trim();
}
export function eligibleTitle(title:string) {
  return /\blist(?:s|ed|ing|ings)?\b|\blaunch(?:ed)?\b|\bnow live\b/i.test(title)&&
    !/\b(?:delist\w*|copy trad\w*|convert|earn|launchpool|pre-market|airdrop|kickstarter|margin)\b|Meme\+/i.test(title);
}
export async function boundedRequest(url:string|URL,signal:AbortSignal,fetcher:typeof fetch,venue:string,limit=1_500_000) {
  const requestSignal=AbortSignal.any([signal,AbortSignal.timeout(10_000)]);
  const response=await listingFetch(url,{signal:requestSignal,redirect:'error'},fetcher);
  if(!response.ok||!response.body) {await response.body?.cancel();throw Error(venue+' HTTP '+response.status);}
  const reader=response.body.getReader();const decoder=new TextDecoder();let size=0;let value='';
  try {
    for(;;) {
      requestSignal.throwIfAborted();
      const part=await reader.read();if(part.done) return value+decoder.decode();
      size+=part.value.byteLength;
      if(size>limit) {await reader.cancel();throw Error(venue+': слишком большой ответ');}
      value+=decoder.decode(part.value,{stream:true});
    }
  } finally {reader.releaseLock();}
}
// Only exact, explicit UTC datetimes. Date-only and UTC offsets stay unknown.
export function utcTime(value:string):number|null {
  if((value.match(/\bUTC\b/gi)?.length??0)!==1||/UTC\s*[+-]/i.test(value)) return null;
  const iso=/\b(20\d{2})-(\d{2})-(\d{2})(?:T|\s+)(\d{1,2}):(\d{2})(?::(\d{2}))?\s*\(?UTC\b/i.exec(value);
  const eng=/\b([a-z]{3,9})\s+(\d{1,2}),?\s+(20\d{2}),?\s+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*\(?UTC\b/i.exec(value);
  if(!iso&&!eng) return null;
  const year=Number(iso?.[1]??eng![3]);
  const month=iso?Number(iso[2])-1:['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(eng![1].slice(0,3).toLowerCase());
  const day=Number(iso?.[3]??eng![2]);const hour=Number(iso?.[4]??eng![4]);
  const minute=Number(iso?.[5]??eng![5]);const second=Number(iso?.[6]??eng?.[6]??0);
  if(month<0||month>11||hour>23||minute>59||second>59||day<1) return null;
  const result=Date.UTC(year,month,day,hour,minute,second);
  return new Date(result).getUTCDate()===day?result:null;
}
export function normalizeVenueBody(announcement:ImportResult['announcement'],body:string):VenueImport {
  if(!body.trim()||body.length>1_000_000) throw Error('Нет содержимого статьи');
  const lines=body.replace(/<\/(?:p|div|li|h[1-6]|tr)>|<br\s*\/?\s*>/gi,'\n')
    .split(/[\r\n]+/).map(plain).filter(Boolean).flatMap(line=>line.split(/(?<=[.!?])\s+/));
  const content=lines.join(' ');
  const events=new Map<string,ListingTerms>();
  const ambiguous=new Set<string>();
  let review:string|null=null;
  const change=/^\s*\[(?:postponed|rescheduled|cancelled|canceled)\]|\b(?:postponement|cancellation|rescheduling) of (?:the )?(?:listing|launch|trading)\b|\b(?:listing|launch|trading) (?:postponed|rescheduled|cancelled|canceled)\b/i.test(announcement.title)||
    lines.some(line=>/\b(?:listing|launch|trading)\b[^.!?]{0,100}\b(?:has been|is|will be)\s+(?:postponed|rescheduled|cancelled|canceled)\b|\b(?:postponement|cancellation|rescheduling) of (?:the )?(?:listing|launch|trading)\b/i.test(line));
  const pairLaunched=(line:string,symbol:string)=>{
    // A neighbouring or future clause cannot supply launch evidence for this pair.
    const clauses=line.split(/;|\b(?:and|but)\s+(?=(?:will|plans? to|is going to)\b)/i);
    return clauses.some(clause=>new RegExp('\\b'+symbol+'\\b').test(clause.replace(/\s*\/\s*/g,''))&&
      !/\b(?:will|plans? to|is going to)\b/i.test(clause)&&
      /\b(?:Bitget (?:has )?(?:listed|launched)|trading is now (?:live|open))\b/i.test(clause));
  };
  const add=(market:ListingTerms['market'],symbol:string,time:number|null,launched=false)=>{
    const key=market+':'+symbol;
    if(ambiguous.has(key)) return;
    const prev=events.get(key);
    if(prev&&prev.startsAt!==null&&time!==null&&prev.startsAt!==time) {prev.startsAt=null;ambiguous.add(key);review='В статье несколько вариантов времени';return;}
    if(!prev) events.set(key,{market,symbol,startsAt:time,depositsAt:null,status:launched?'launched':'announced'});
    else if(time!==null) prev.startsAt=time;
  };
  // Futures rows bind symbol and launch time to the same table row, never an adjacent promotion.
  for(const table of body.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows=[...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row=>[...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell=>plain(cell[1])));
    const header=rows[0]??[];
    const futures=/\bfutures\b/i.test(content)&&!/\b(?:delivery|expiry|expiration)\b/i.test(content);
    if(futures&&/^Feature$/i.test(header[0]??'')) {
      const pairs=rows.find(row=>/^Trading Pair$/i.test(row[0]??''));
      const times=rows.find(row=>/^(?:Listing|Launch) Time$/i.test(row[0]??''));
      if(pairs&&times) for(let column=1;column<pairs.length;column++) {
        if(/^[A-Z0-9]{1,30}(?:USDT|USDC|USD)$/.test(pairs[column])) add('perpetual',pairs[column],utcTime(times[column]??''));
      }
    }
    const symbolIndex=header.findIndex(cell=>/^(?:Futures|Trading Pair|Spot Trading Pair|Pair)$/i.test(cell));
    const timeIndex=header.findIndex(cell=>/^(?:Launch Time|Listing Time|Trading Time|Trading Starts)$/i.test(cell));
    if(symbolIndex<0||timeIndex<0) continue;
    for(const row of rows.slice(1)) {
      const pair=row[symbolIndex]??'';
      if(futures&&/^[A-Z0-9]{1,30}(?:USDT|USDC|USD)$/.test(pair)) add('perpetual',pair,utcTime(row[timeIndex]??''));
      else if(/^[A-Z0-9]{1,20}\/(?:USDT|USDC|BTC|ETH|USD)$/.test(pair)&&/\bspot\b/i.test(content)) add('spot',pair.replace('/',''),utcTime(row[timeIndex]??''));
    }
  }
  for(const line of lines) {
    if(/\b(?:perpetual|perps)\b/i.test(line)&&!/\b(?:example|fee =|opens a long)\b/i.test(line)) {
      for(const match of line.matchAll(/\b([A-Z0-9]{1,30}(?:USDT|USDC|USD))\b/g)) {
        add('perpetual',match[1],/\b(?:launch|list|trad)\w*/i.test(line)?utcTime(line):null,pairLaunched(line,match[1]));
      }
    }
    if(/\bspot\b/i.test(content)&&/\b(?:pair|trading|list)\w*/i.test(line)&&!/\b(?:futures|perpetual|perps|contract|grid|bot|promotion|zero.fee)\b/i.test(line)) {
      for(const match of line.matchAll(/\b([A-Z0-9]{1,20})\s*\/\s*(USDT|USDC|BTC|ETH|USD)\b/g)) add('spot',match[1]+match[2],utcTime(line),pairLaunched(line,match[1]+match[2]));
    }
  }
  if(change) return {announcement,events:[],review:'Изменение сроков или отмена требует сверки с анонсом'};
  // An article about an already launched group must not become an undated pending listing.
  // Only discard ambiguous entries here: a separately scheduled future pair remains valid.
  if(/\bBitget (?:has )?(?:listed|launched)\b/i.test(content)) {
    for(const [key,event] of events) {
      if(event.status==='announced'&&event.startsAt===null) {
        events.delete(key);
        review='Групповой запуск требует сверки статуса каждой торговой пары';
      }
    }
  }
  return {announcement,events:[...events.values()],review:review??(events.size?null:'Не удалось однозначно извлечь рынок и торговую пару из статьи')};
}

import type {ImportResult,ListingTerms} from './normalize.ts';
import {listingFetch} from '../exchanges/rest.ts';
export type OfficialImport=ImportResult&{articleUnavailable?:boolean};
export type Item={id:string;url:string;title:string;publishTime:number|null};
export async function request(url:string,signal:AbortSignal,fetcher:typeof fetch) {
  signal.throwIfAborted();
  const response=await listingFetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(10_000)]),redirect:'error'},fetcher);
  if(!response.ok||!response.body) {await response.body?.cancel();throw Error('Анонсы HTTP '+response.status);}
  const reader=response.body.getReader(),decoder=new TextDecoder();let size=0,text='';
  try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>2_000_000){await reader.cancel();throw Error('Слишком большой ответ анонсов');}
    text+=decoder.decode(value,{stream:true});
  }} finally {reader.releaseLock();}
  text+=decoder.decode();
  if(!text.trim()||/<title>\s*(?:access denied|just a moment)/i.test(text))throw Error('Статья недоступна');
  return text;
}
export function lines(html:string) {
  return html.replace(/<!--[\s\S]*?-->/g,'').replace(/<(script|style|head|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
    .replace(/<\/?(?:p|li|div|h[1-6]|tr|br|section)\b[^>]*>/gi,'\n').replace(/<[^>]*>/g,'')
    .replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&#(x[0-9a-f]+|[0-9]+);/gi,(_,v:string)=>{
      const code=v[0].toLowerCase()==='x'?parseInt(v.slice(1),16):Number(v);return code>0&&code<=0x10ffff?String.fromCodePoint(code):' ';
    }).split(/[\r\n]+/).map(x=>x.replace(/\s+/g,' ').trim()).filter(Boolean);
}
const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
// Only an explicit UTC timezone is accepted. A publication date is never an event time.
export function utc(text:string):number|null {
  if((text.match(/\bUTC\b/gi)?.length??0)!==1||/UTC\s*[+-]|\d{1,2}:\d{2}\s*[–−-]\s*\d/i.test(text))return null;
  const english=/\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(20\d{2}),?\s+(\d{1,2}):(\d{2})\s*\(?UTC\)?/i.exec(text);
  const reverse=/\b(\d{1,2}):(\d{2})\s*\(?UTC\)?\s*(?:on\s+|,\s*)?([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(20\d{2})/i.exec(text);
  const iso=/\b(20\d{2})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})\s*\(?UTC\)?/i.exec(text);
  let year:number,month:number,day:number,hour:number,minute:number;
  if(english){year=+english[3];month=months.indexOf(english[1].slice(0,3).toLowerCase());day=+english[2];hour=+english[4];minute=+english[5];}
  else if(reverse){year=+reverse[5];month=months.indexOf(reverse[3].slice(0,3).toLowerCase());day=+reverse[4];hour=+reverse[1];minute=+reverse[2];}
  else if(iso){year=+iso[1];month=+iso[2]-1;day=+iso[3];hour=+iso[4];minute=+iso[5];}else return null;
  if(month<0||month>11||day<1||hour>23||minute>59)return null;
  const value=Date.UTC(year,month,day,hour,minute);return new Date(value).getUTCDate()===day?value:null;
}
export function candidate(title:string) {
  return /\b(?:list|listing|lists|launch|launches|now supports)\b/i.test(title)&&
    !/\b(?:delist\w*|earn|pre-market|pre-ipo|migration|launchpool)\b/i.test(title.replace(/\band Launch Launchpool\b/i,''));
}
const pair=/\b([A-Z][A-Z0-9]{0,29})\s*\/\s*(USDT|USDC|USD|BTC|ETH)\b/gi;
export function parseEvents(body:string,provider:'gate'|'okx',titles:string[]=[]):Pick<ImportResult,'events'|'review'> {
  const content=lines(body);const events:ListingTerms[]=[];
  // Status changes need dedicated semantics; never silently re-announce a cancelled/postponed listing.
  // Titles can update before the cached body. Use them only to block stale schedules,
  // never as evidence for a pair, market or launch time.
  if([...titles,...content].some(x=>/\b(?:postponed|rescheduled|cancelled|canceled|delisting)\b/i.test(x)))
    return {events,review:'Изменение статуса листинга требует сверки с анонсом'};
  const symbols=(line:string)=>[...line.matchAll(pair)].map(m=>(m[1]+m[2]).toUpperCase());
  let current:string[]=[];let review:string|null=null;
  const add=(market:'spot'|'perpetual',symbol:string,line:string)=>{
    const startsAt=utc(line);if(startsAt===null)review='Время запуска требует сверки с анонсом';
    const existing=events.find(x=>x.market===market&&x.symbol===symbol);
    if(existing){if(existing.startsAt!==startsAt){existing.startsAt=null;review='Противоречивое время запуска';}return;}
    events.push({market,symbol,startsAt,depositsAt:null,status:'announced'});
  };
  for(const line of content) {
    const names=symbols(line);
    if(provider==='gate'&&/^Trading Pairs?\s*:/i.test(line))current=names;
    if(provider==='okx'&&/^[A-Z][A-Z0-9]{0,29}\s*\/\s*(?:USDT|USDC|USD|BTC|ETH)$/i.test(line))current=names;
    if(/\bperpetual(?: futures?| contracts?)? trading (?:will (?:open|start)|opens|starts)\b/i.test(line)) {
      for(const symbol of names)add('perpetual',symbol,line);
    }else if(/^(?:Spot Trading Start Time|Spot trading opens)\s*:/i.test(line)) {
      // Gate's shared schedule is safe only when a single explicitly labelled pair precedes it.
      if(current.length===1)add('spot',current[0],line);else review='Торговую пару и время требуется сверить';
    }else if(names.length===1&&/\bspot trading (?:will (?:open|start)|opens|starts)\b/i.test(line))add('spot',names[0],line);
  }
  return {events,review:review??(events.length?null:'Не удалось однозначно извлечь рынок и торговую пару')};
}
export async function readArticles(items:Item[],signal:AbortSignal,fetcher:typeof fetch,parse:(item:Item,html:string)=>OfficialImport) {
  const result:OfficialImport[]=[];const budget=AbortSignal.any([signal,AbortSignal.timeout(18_000)]);
  for(let n=0;n<items.length;n+=3) {
    result.push(...await Promise.all(items.slice(n,n+3).map(async item=>{
      try{return parse(item,await request(item.url,budget,fetcher));}
      catch {signal.throwIfAborted();return {announcement:item,events:[],review:'Официальная статья недоступна для проверки',articleUnavailable:true};}
    })));
  }
  return result;
}

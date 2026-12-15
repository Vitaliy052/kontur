import {z} from 'zod';
import {listingFetch} from '../exchanges/rest.ts';
import type {ImportResult,ListingMarket,ListingStatus} from './normalize.ts';

export type BingxImport=ImportResult&{articleUnavailable?:boolean};
const schema=z.object({code:z.literal(0),data:z.array(z.object({
  title:z.string().min(1).max(1000),url:z.string().max(2048),
  releaseTime:z.string().max(100).optional(),content:z.string().max(200_000).nullable().optional(),
})).max(100)});
type Article=z.infer<typeof schema>['data'][number];

// Official public Content API includes the complete article, so a second HTML fetch is unnecessary.
// https://github.com/BingX-API/api-ai-skills/tree/main/skills/announcement
async function request(url:URL,signal:AbortSignal,fetcher:typeof fetch) {
  signal.throwIfAborted();
  const response=await listingFetch(url,{signal,redirect:'error',headers:{'X-SOURCE-KEY':'BX-AI-SKILL'}},fetcher);
  if(!response.ok||!response.body) {
    await response.body?.cancel();
    throw Error('BingX HTTP '+response.status);
  }
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let bytes=0,text='';
  try {
    for(;;) {
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      if(done) return text+decoder.decode();
      bytes+=value.byteLength;
      if(bytes>2_000_000) {await reader.cancel();throw Error('Слишком большой ответ BingX');}
      text+=decoder.decode(value,{stream:true});
    }
  } finally {reader.releaseLock();}
}
function official(value:string) {
  const url=URL.parse(value);
  if(!url||url.protocol!=='https:'||url.hostname!=='bingx.com'||url.port||url.username||url.password) return null;
  const match=/^\/en(?:-us)?\/support\/articles\/(\d{1,30})\/?$/.exec(url.pathname);
  if(!match) return null;
  url.search='';url.hash='';
  return {id:'bingx:'+match[1],url:url.href};
}
function lines(html:string) {
  return html.replace(/<(script|style|head|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
    .replace(/<\/?(?:div|p|br|li|tr|h[1-6])\b[^>]*>/gi,'\n').replace(/<[^>]*>/g,'')
    .replace(/&nbsp;|&bull;|&#8226;/gi,' ').replace(/&amp;/gi,'&')
    .split(/[\r\n]+/).map(x=>x.replace(/\s+/g,' ').trim()).filter(Boolean);
}
const months=['january','february','march','april','may','june','july','august','september','october','november','december'];
function utc(value:string):number|null {
  if((value.match(/\bUTC\b/gi)?.length??0)!==1) return null;
  const iso=/(20\d\d)-(\d\d)-(\d\d),?\s+(\d{1,2}):(\d\d)(?::(\d\d))?\s*\(UTC(?:\+0)?\)/i.exec(value);
  const english=/(\d{1,2})\s+([A-Za-z]+)\s+(20\d\d)\s+(\d{1,2}):(\d\d)\s*(AM|PM)?\s*\(UTC\)/i.exec(value);
  if(!iso&&!english) return null;
  const year=Number(iso?.[1]??english?.[3]);
  const month=iso?Number(iso[2])-1:months.indexOf(english![2].toLowerCase());
  const day=Number(iso?.[3]??english?.[1]);
  let hour=Number(iso?.[4]??english?.[4]);
  const minute=Number(iso?.[5]??english?.[5]),second=Number(iso?.[6]??0);
  if(english?.[6]) {
    if(hour<1||hour>12) return null;
    hour=hour%12+(english[6].toUpperCase()==='PM'?12:0);
  }
  if(month<0||month>11||day<1||hour>23||minute>59||second>59) return null;
  const date=Date.UTC(year,month,day,hour,minute,second);
  return new Date(date).getUTCDate()===day?date:null;
}
function normalize(article:Article,identity:{id:string;url:string}):BingxImport {
  const published=article.releaseTime&&/T.*(?:Z|[+-]\d\d:\d\d)$/.test(article.releaseTime)?Date.parse(article.releaseTime):NaN;
  const result:BingxImport={announcement:{...identity,title:article.title,publishTime:Number.isFinite(published)?published:null},events:[],review:null};
  if(!article.content?.trim()) return {...result,articleUnavailable:true,review:'Текст анонса BingX недоступен'};
  const body=lines(article.content);
  // Only article declarations establish market and pairs. Feed category and title are insufficient.
  let market:ListingMarket|null=null;
  if(body.some(x=>/\bBingX Spot (?:will be listing|has listed)\b/i.test(x))) market='spot';
  if(body.some(x=>/\bBingX Perpetual Futures (?:will open trading|has opened trading)\b/i.test(x))) market=market?null:'perpetual';
  const symbols=new Set<string>();
  if(market==='spot') for(const line of body.filter(x=>/^Trading Pair\(s\):/i.test(x))) {
    for(const pair of line.matchAll(/\b([a-z0-9]{1,20})\/(USDT|USDC|BTC|ETH)\b/gi)) symbols.add((pair[1]+pair[2]).toUpperCase());
  }
  if(market==='perpetual') for(const line of body.filter(x=>/^Perpetual Futures:/i.test(x))) {
    for(const name of line.slice(line.indexOf(':')+1).split(/,|\band\b/i).map(x=>x.trim().toUpperCase())) {
      if(/^[A-Z0-9]{1,30}(?:USDT|USDC|USD)$/.test(name)) symbols.add(name);
    }
  }
  if(!market||!symbols.size) return {...result,review:'Не удалось однозначно извлечь рынок и торговую пару из текста BingX'};
  for(const symbol of symbols) {
    const base=market==='spot'?symbol.replace(/(?:USDT|USDC|BTC|ETH)$/,''):symbol.replace(/(?:USDT|USDC|USD)$/,'');
    const starts=new Set<number>(),deposits=new Set<number>();
    let invalid=false,status:ListingStatus='announced';
    for(const line of body) {
      const spot=/^(.+?)\s+(Trading|Deposit) Time:\s*(.+)$/i.exec(line);
      if(market==='spot'&&spot&&spot[1].split(/\s+and\s+|,\s*/i).some(x=>x.toUpperCase()===base)) {
        const at=utc(spot[3]);
        if(at===null) invalid=true;
        else (spot[2].toLowerCase()==='trading'?starts:deposits).add(at);
      }
      const future=/^BingX Perpetual Futures (will open trading|has opened trading) for (.+?) at (.+?)\.?$/i.exec(line);
      if(market==='perpetual'&&future&&future[2].split(/,\s*|\s+and\s+/i).some(x=>[symbol,base].includes(x.toUpperCase()))) {
        const at=utc(future[3]);if(at===null) invalid=true;else starts.add(at);
        if(/^has /i.test(future[1])) status='launched';
      }
    }
    // Revision language must be reviewed rather than accidentally keeping an obsolete schedule.
    const changed=/\b(?:postpon\w*|reschedul\w*|cancell?\w*)\b/i.test(article.title)||body.some(x=>/\b(?:listing|trading)\b.{0,60}\b(?:postponed|rescheduled|cancelled|canceled)\b/i.test(x));
    if(changed) {result.review='Изменение условий листинга BingX требует сверки';continue;}
    if(invalid||starts.size!==1||deposits.size>1) result.review='Время листинга BingX требует сверки с анонсом';
    result.events.push({market,symbol,status,startsAt:starts.size===1&&!invalid?[...starts][0]:null,depositsAt:deposits.size===1?[...deposits][0]:null});
  }
  return result;
}
export async function readBingxListings(signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<BingxImport[]> {
  const bounded=AbortSignal.any([signal,AbortSignal.timeout(25_000)]);
  const articles=new Map<string,BingxImport>();
  for(const contentType of ['SpotListing','FuturesListing']) {
    for(let page=1;page<=4;page++) {
      const url=new URL('https://open-api.bingx.com/openApi/content/v1/announcement');
      url.search=new URLSearchParams({contentType,language:'en-us',page:String(page)}).toString();
      const requestSignal=AbortSignal.any([bounded,AbortSignal.timeout(10_000)]);
      const {data}=schema.parse(JSON.parse(await request(url,requestSignal,fetcher)));
      for(const article of data) {
        const identity=official(article.url);
        if(!identity||articles.has(identity.id)||/\b(?:delist\w*|earn|staking|launchpool)\b/i.test(article.title)) continue;
        articles.set(identity.id,normalize(article,identity));
      }
      if(data.length<10) break;
    }
  }
  return [...articles.values()];
}

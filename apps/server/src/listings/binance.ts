import {z} from 'zod';
import {listingFetch} from '../exchanges/rest.ts';
import {officialAnnouncementUrl} from './normalize.ts';
import type {ImportResult,ListingMarket,ListingStatus} from './normalize.ts';

const origin='https://www.binance.com';
const cms='/bapi/composite/v1/public/cms/article/';
const catalogId=48;
const pageSize=20;
const maxPages=2;
const articleConcurrency=2;
const detailCacheMs=15*60*1000;
const retryAfterByFetcher=new WeakMap<typeof fetch,number>();
const id=z.string().regex(/^[a-f0-9]{32}$/i).transform(value=>value.toLowerCase());
const entry=z.object({code:id,title:z.string().min(1).max(1000),releaseDate:z.number().int().positive().max(253402300799999).optional()});
const catalog=z.object({catalogId:z.literal(catalogId),total:z.number().int().nonnegative(),articles:z.array(entry).max(pageSize)});
const indexSchema=z.object({code:z.literal('000000'),data:z.object({catalogs:z.array(z.unknown())})});
const detailSchema=z.object({code:z.literal('000000'),data:z.object({code:id,body:z.string().min(1)})});
type Article=z.infer<typeof entry>;
export type BinanceImport=ImportResult&{articleUnavailable?:boolean};
const detailCache=new Map<string,{title:string;releaseDate?:number;expiresAt:number;result:ImportResult}>();

const spotPairs=/\b([A-Z0-9]{1,20})\s*\/\s*([A-Z0-9]{2,12})\b/g;
const futuresPairs=/\b[A-Z0-9]{1,30}USDT\b/g;
const utc=/\b(20\d{2})-(\d{2})-(\d{2})(?:T|\s+(?:at\s+)?)(\d{2}):(\d{2})(?::(\d{2}))?\s*(?:\(UTC\)|UTC\b(?!\s*[+-]\s*\d)|Z\b)/gi;
const offSpotTitle=/\b(?:earn|loans?|margin|convert|options?|trading bots?)\b/i;
const spotTitle=/\b(?:will list|to list|listing of|(?:will )?add(?:s|ing)? (?:new )?.*?trading pairs? (?:on|for) Binance Spot|new spot trading pairs?)\b/i;
const futuresTitle=/\b(?:will launch|to launch|launch of|will list|to list|listing of|postpon(?:e|ed|ement)|cancell?(?:ed|ation))\b/i;
const spotLabel=/^(?:(?:new|the (?:following|new)) )?(?:spot )?trading pairs?\s*:/i;
const spotOpen=/\b(?:will open trading|open trading for|will be available for trading|spot trading (?:will )?(?:open|start|begin)|will list)\b/i;
const offSpot=/\b(?:withdrawals?|deposits?|margin|algo orders?|trading bots?|copy trading|promotions?|Binance Alpha|Binance Convert)\b/i;
const futuresLaunch=/\b(?:will launch|will list|will be (?:launched|admitted to trading)|(?:trading|launch) (?:starts|time))\b/i;
const revision=/\b(?:postponed|rescheduled|cancelled|canceled|postponement|cancellation)\b/i;
const blocks=new Set(['br','div','h1','h2','h3','h4','li','p','section','tr']);

function marketFor(title:string):ListingMarket|null {
  if(/\b(?:delist(?:s|ing)?|removal|remove[sd]?|pre[- ]market|collateral|funding rate)\b/i.test(title)) return null;
  if(/\bperpetual contracts?\b/i.test(title)&&futuresTitle.test(title)) return 'perpetual';
  if(spotTitle.test(title)&&(!offSpotTitle.test(title)||/\bBinance Spot\b/i.test(title))) return 'spot';
  return null;
}

function times(line:string) {
  const values=new Set<number>();
  for(const match of line.matchAll(utc)) {
    const [year,month,day,hour,minute,second]=match.slice(1).map(value=>Number(value??0));
    if(month<1||month>12||day<1||day>31||hour>23||minute>59||second>59) continue;
    const timestamp=Date.UTC(year,month-1,day,hour,minute,second);
    if(new Date(timestamp).getUTCDate()===day) values.add(timestamp);
  }
  return values;
}

function cmsText(value:unknown,depth=0,inCell=false):string {
  if(depth>64||!value||typeof value!=='object') return '';
  const node=value as {node?:string;tag?:string;text?:string;child?:unknown[]};
  if(node.node==='text') return typeof node.text==='string'?node.text:'';
  const tag=typeof node.tag==='string'?node.tag.toLowerCase():'';
  if(tag==='script'||tag==='style'||tag==='img') return '';
  const cell=tag==='td'||tag==='th';
  const children=Array.isArray(node.child)?node.child.map(child=>cmsText(child,depth+1,inCell||cell)).join(''):'';
  if(cell) return children+' | ';
  if(blocks.has(tag)) return inCell?' '+children+' ':'\n'+children+'\n';
  return children;
}

function articleLines(body:string) {
  const text=cmsText(JSON.parse(body));
  const lines=text.replace(/&nbsp;|&#160;|&thinsp;/gi,' ').replace(/&amp;/gi,'&')
    .split(/[\r\n]+|(?<=[.!?])\s+(?=[A-Z])/).map(line=>line.replace(/\s+/g,' ').trim()).filter(Boolean);
  if(!lines.length) throw Error('Пустой текст анонса Binance');
  return lines;
}

function normalize(article:Article,market:ListingMarket,lines:string[]):ImportResult {
  const official=officialAnnouncementUrl('binance',`${origin}/en/support/announcement/detail/${article.code}`)!;
  const announcement={...official,title:article.title,publishTime:article.releaseDate??null};
  const schedule=new Map<string,Set<number>>();
  const add=(symbols:string[],starts:Set<number>)=>{
    for(const symbol of symbols) {
      const result=schedule.get(symbol)??new Set<number>();
      for(const timestamp of starts) result.add(timestamp);
      schedule.set(symbol,result);
    }
  };
  const statusChanges=new Map<string,{statuses:Set<ListingStatus>;dates:Set<number>}>();
  const globalSpotTime=new Set<number>();
  const unresolvedChanges=new Set<ListingStatus>();
  const pairs=(line:string)=>market==='spot'?[...line.matchAll(spotPairs)].map(match=>match[1]+match[2]):line.match(futuresPairs)??[];
  add(pairs(article.title),new Set());
  for(const [index,line] of lines.entries()) {
    const change=revision.exec(line);
    if(change&&/\b(?:listing|trading|launch)\b/i.test(line)&&!offSpot.test(line)) {
      const status:ListingStatus=/^cancel/i.test(change[0])?'cancelled':'postponed';
      const symbols=pairs(line);
      if(!symbols.length) unresolvedChanges.add(status);
      const replacement=/\b(?:postponed|rescheduled) to\s+(.+)/i.exec(line);
      const dates=replacement?times(replacement[1]):new Set<number>();
      for(const symbol of symbols) {
        const terms=statusChanges.get(symbol)??{statuses:new Set<ListingStatus>(),dates:new Set<number>()};
        terms.statuses.add(status);
        for(const timestamp of dates) terms.dates.add(timestamp);
        statusChanges.set(symbol,terms);
      }
      add(symbols,new Set());
      continue;
    }
    if(market==='spot') {
      // Official spot launch clauses may also enable bots in the same sentence.
      const explicitSpotOpen=/\bBinance(?: Exchange)? will open trading\b/i.test(line)&&/\bSpot\b/i.test(line)&&/\btrading pairs?\b/i.test(line);
      if((!offSpot.test(line)||explicitSpotOpen)&&(spotLabel.test(line)||spotOpen.test(line))) {
        const symbols=pairs(line);
        const starts=times(line);
        add(symbols,starts);
        if(!symbols.length&&spotOpen.test(line)&&(/\bspot trading pairs?\b/i.test(line)||explicitSpotOpen)) for(const time of starts) globalSpotTime.add(time);
      }
      continue;
    }
    if(/^USD[ⓈS]-?M?\s+Perpetual Contracts?\s*\|/i.test(line)&&/^Launch Time\s*\|/i.test(lines[index+1]??'')) {
      const contracts=line.split('|').slice(1,-1);
      const launches=lines[index+1].split('|').slice(1,-1);
      if(contracts.length===launches.length) contracts.forEach((contract,column)=>add(pairs(contract),times(launches[column])));
    } else if(/\bPerpetual Contracts?\b/i.test(line)&&(futuresLaunch.test(line)||/^20\d{2}-\d{2}-\d{2}/.test(line))) {
      add(pairs(line),times(line));
    }
  }
  const titleChange=revision.exec(article.title);
  if(titleChange) unresolvedChanges.add(/^cancel/i.test(titleChange[0])?'cancelled':'postponed');
  let review:string|null=schedule.size?null:'Не удалось однозначно извлечь рынок и торговую пару';
  const events:ImportResult['events']=[];
  for(const [symbol,dates] of schedule) {
    const changes=statusChanges.get(symbol);
    const statuses=changes?.statuses??unresolvedChanges;
    if(statuses.size>1||(unresolvedChanges.size&&schedule.size>1&&!statusChanges.has(symbol))) {
      review='Условия изменения листинга требуют сверки с анонсом';
      continue;
    }
    const status=statuses.values().next().value??'announced';
    const starts=status==='announced'?(dates.size?dates:globalSpotTime):changes?.dates??new Set<number>();
    if(starts.size>1) review='В анонсе указано несколько вариантов времени';
    events.push({market,symbol,startsAt:status!=='cancelled'&&starts.size===1?[...starts][0]:null,depositsAt:null,status});
  }
  return {announcement,events,review};
}

async function request(query:string,params:Record<string,string>,signal:AbortSignal,fetcher:typeof fetch,limit:number):Promise<unknown> {
  if((retryAfterByFetcher.get(fetcher)??0)>Date.now()) throw Error('Binance временно ограничил частоту запросов');
  const url=new URL(cms+query,origin);
  url.search=new URLSearchParams(params).toString();
  const response=await listingFetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(8_000)]),redirect:'error',
    headers:{accept:'application/json','accept-language':'en-US',clienttype:'web'}},fetcher);
  if(!response.ok||!response.body) {
    if(response.status===429||response.status===418) {
      const retry=response.headers.get('retry-after');
      const now=Date.now();
      const until=retry&&/^\d+$/.test(retry)?now+Number(retry)*1000:Date.parse(retry??'');
      retryAfterByFetcher.set(fetcher,Number.isFinite(until)&&until>now?until:now+3*60_000);
    }
    await response.body?.cancel();
    throw Error(`Binance HTTP ${response.status}`);
  }
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let body='';
  let bytes=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) return JSON.parse(body+decoder.decode());
      bytes+=value.byteLength;
      if(bytes>limit) {
        await reader.cancel();
        throw Error('Слишком большой ответ Binance');
      }
      body+=decoder.decode(value,{stream:true});
    }
  } finally {reader.releaseLock();}
}

async function readCatalogPage(page:number,signal:AbortSignal,fetcher:typeof fetch) {
  const params={type:'1',catalogId:String(catalogId),pageNo:String(page),pageSize:String(pageSize)};
  const {data}=indexSchema.parse(await request('list/query',params,signal,fetcher,512_000));
  const result=data.catalogs.map(value=>catalog.safeParse(value)).find(value=>value.success);
  if(!result?.success) throw Error('Каталог листингов Binance не найден');
  return result.data;
}

export async function readBinanceListings(signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<BinanceImport[]> {
  const articles=new Map<string,{article:Article;market:ListingMarket}>();
  for(let page=1;page<=maxPages;page++) {
    const result=await readCatalogPage(page,signal,fetcher).catch(error=>{
      signal.throwIfAborted();
      if(page===1) {
        if(error instanceof TypeError||(error instanceof Error&&error.name==='TimeoutError')) return readCatalogPage(page,signal,fetcher);
        throw error;
      }
      return null;
    });
    if(!result) break;
    for(const article of result.articles) {
      const market=marketFor(article.title);
      if(market&&!articles.has(article.code)) articles.set(article.code,{article,market});
    }
    if(page*pageSize>=result.total||!result.articles.length) break;
  }
  const pending=[...articles.values()];
  const results:BinanceImport[]=[];
  const detailSignal=AbortSignal.any([signal,AbortSignal.timeout(25_000)]);
  const useCache=fetcher===fetch;
  if(useCache) {
    for(const [code,previous] of detailCache) if(!articles.has(code)||previous.expiresAt<=Date.now()) detailCache.delete(code);
  }
  for(let offset=0;offset<pending.length;offset+=articleConcurrency) {
    const batch=pending.slice(offset,offset+articleConcurrency);
    results.push(...await Promise.all(batch.map(async({article,market})=>{
      try {
        signal.throwIfAborted();
        const cached=useCache?detailCache.get(article.code):undefined;
        if(cached&&cached.title===article.title&&cached.releaseDate===article.releaseDate) return cached.result;
        detailSignal.throwIfAborted();
        const {data}=detailSchema.parse(await request('detail/query',{articleCode:article.code},detailSignal,fetcher,2_000_000));
        if(data.code!==article.code) throw Error('Binance вернул другой анонс');
        const result=normalize(article,market,articleLines(data.body));
        if(useCache) detailCache.set(article.code,{title:article.title,releaseDate:article.releaseDate,expiresAt:Date.now()+detailCacheMs,result});
        return result;
      } catch {
        signal.throwIfAborted();
        return {...normalize(article,market,[]),articleUnavailable:true};
      }
    })));
  }
  return results;
}

import {z} from 'zod';
import {isBybitListingTitle,normalizeBybit,normalizeBybitIndex,officialAnnouncementUrl} from './normalize.ts';
import type {ImportResult,ListingTerms} from './normalize.ts';

const indexSchema=z.object({
  retCode:z.literal(0),
  result:z.object({
    total:z.number().int().nonnegative(),
    list:z.array(z.object({
      title:z.string().min(1).max(1000),url:z.string().max(2048),
      description:z.string().max(16_000).optional().catch(undefined),
      publishTime:z.number().int().positive().max(253402300799999).optional(),
    })),
  }),
});
const pageSize=20;
const articleConcurrency=4;
const instrumentSchema=z.object({retCode:z.literal(0),result:z.object({list:z.array(z.object({
  symbol:z.string(),status:z.string(),isPreListing:z.boolean().optional(),launchTime:z.string().optional(),
}))})});
export const bybitPages=4;
export type BybitImport=ImportResult&{articleUnavailable?:boolean};
type IndexItem=z.infer<typeof indexSchema>['result']['list'][number];

async function request(url:URL|string,signal:AbortSignal,fetcher:typeof fetch,limit:number) {
  const response=await fetcher(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(10_000)]),redirect:'error'});
  if(!response.ok||!response.body) {
    await response.body?.cancel();
    throw Error('Bybit HTTP '+response.status);
  }
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let bytes=0;
  let text='';
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) return text+decoder.decode();
      bytes+=value.byteLength;
      if(bytes>limit) {
        await reader.cancel();
        throw Error('Слишком большой ответ Bybit');
      }
      text+=decoder.decode(value,{stream:true});
    }
  } finally {reader.releaseLock();}
}

async function confirmStartedListings(results:BybitImport[],signal:AbortSignal,fetcher:typeof fetch) {
  const byInstrument=new Map<string,ListingTerms[]>();
  for(const event of results.flatMap(row=>row.events)) {
    if(event.status!=='announced'||event.startsAt!==null) continue;
    const key=event.market+'|'+event.symbol;
    const group=byInstrument.get(key);
    if(group) group.push(event);
    else byInstrument.set(key,[event]);
  }
  const marketSignal=AbortSignal.any([signal,AbortSignal.timeout(4500)]);
  await Promise.all([...byInstrument.values()].slice(0,8).map(async group=>{
    const {market,symbol}=group[0];
    const url=new URL('https://api.bybit.com/v5/market/instruments-info');
    url.search=new URLSearchParams({category:market==='spot'?'spot':'linear',symbol}).toString();
    try {
      const data=instrumentSchema.parse(JSON.parse(await request(url,marketSignal,fetcher,32_000)));
      const live=data.result.list.find(item=>item.symbol===symbol&&item.status==='Trading'&&!item.isPreListing);
      if(!live) return;
      const launch=Number(live.launchTime);
      if(launch>Date.now()) return;
      for(const event of group) {
        event.status='launched';
        if(Number.isSafeInteger(launch)&&launch>0) event.startsAt=launch;
      }
    } catch { signal.throwIfAborted(); }
  }));
}

export async function readBybitListings(signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<BybitImport[]> {
  const articles=new Map<string,IndexItem>();
  for(let page=1;page<=bybitPages;page++) {
    const url=new URL('https://api.bybit.com/v5/announcements/index');
    url.search=new URLSearchParams({locale:'en-US',type:'new_crypto',limit:String(pageSize),page:String(page)}).toString();
    const {result}=indexSchema.parse(JSON.parse(await request(url,signal,fetcher,512_000)));
    for(const item of result.list) {
      if(!isBybitListingTitle(item.title)) continue;
      const official=officialAnnouncementUrl('bybit',item.url);
      if(!official) continue;
      if(!articles.has(official.id)) articles.set(official.id,{...item,url:official.url});
    }
    if(page*pageSize>=result.total||result.list.length===0) break;
  }
  const pending=[...articles.values()];
  const result:BybitImport[]=[];
  const fromIndex=(item:IndexItem):BybitImport=>({...normalizeBybitIndex(item),articleUnavailable:true});
  const articleSignal=AbortSignal.any([signal,AbortSignal.timeout(12_000)]);
  // Bound concurrency separately from the market adapter and preserve article order for revision matching.
  for(let index=0;index<pending.length;index+=articleConcurrency) {
    const batch=await Promise.all(pending.slice(index,index+articleConcurrency).map(async (item):Promise<BybitImport>=>{
      try {
        const article=await request(item.url,articleSignal,fetcher,5_000_000);
        if(!article.trim()||/<title>\s*(?:just a moment|access denied)\b/i.test(article)) throw Error('Статья недоступна');
        return normalizeBybit(item,article);
      } catch {
        signal.throwIfAborted();
        return fromIndex(item);
      }
    }));
    result.push(...batch);
    if(articleSignal.aborted||batch.every(item=>item.articleUnavailable)) {
      result.push(...pending.slice(index+articleConcurrency).map(fromIndex));
      break;
    }
  }
  await confirmStartedListings(result,signal,fetcher);
  return result;
}

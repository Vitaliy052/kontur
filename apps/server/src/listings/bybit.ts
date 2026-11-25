import {z} from 'zod';
import {isBybitListingTitle,normalizeBybit,officialAnnouncementUrl} from './normalize.ts';
import type {ImportResult} from './normalize.ts';

const indexSchema=z.object({
  retCode:z.literal(0),
  result:z.object({
    total:z.number().int().nonnegative(),
    list:z.array(z.object({
      title:z.string().min(1).max(1000),url:z.string().max(2048),
      publishTime:z.number().int().positive().max(253402300799999).optional(),
    })),
  }),
});
const pageSize=20;
export const bybitPages=4;
export type BybitImport=ImportResult&{articleUnavailable?:boolean};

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

export async function readBybitListings(signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<BybitImport[]> {
  const articles=new Map<string,z.infer<typeof indexSchema>['result']['list'][number]>();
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
  const pending=[...articles.entries()];
  const result:BybitImport[]=[];
  // Bound concurrency separately from the market adapter and preserve article order for revision matching.
  for(let index=0;index<pending.length;index+=4) {
    const batch=await Promise.all(pending.slice(index,index+4).map(async ([id,item]):Promise<BybitImport>=>{
      try {
        const article=await request(item.url,signal,fetcher,5_000_000);
        if(!article.trim()||/<title>\s*(?:just a moment|access denied)\b/i.test(article)) throw Error('Статья недоступна');
        return normalizeBybit(item,article);
      } catch {
        signal.throwIfAborted();
        return {announcement:{id,url:item.url,title:item.title,publishTime:item.publishTime??null},events:[],
          review:'Не удалось прочитать текст официального анонса',articleUnavailable:true};
      }
    }));
    result.push(...batch);
  }
  return result;
}

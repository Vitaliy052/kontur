import {z} from 'zod';
import {boundedRequest,eligibleTitle,normalizeVenueBody} from './bitget-mexc-common.ts';
import type {VenueImport} from './bitget-mexc-common.ts';

const schema=z.object({code:z.literal('00000'),data:z.array(z.object({
  annId:z.string().regex(/^\d{1,30}$/),annTitle:z.string().min(1).max(1000),
  annType:z.string(),annSubType:z.string(),annUrl:z.string().max(2048),
  cTime:z.string().regex(/^\d{10,15}$/).optional(),createdTime:z.string().regex(/^\d{10,15}$/).optional(),
})).max(10)});
const bodySchema=z.object({queries:z.array(z.object({state:z.object({data:z.unknown()})})).max(200)});
const articleSchema=z.object({articleDetails:z.object({contentId:z.string(),content:z.string().min(1).max(1_000_000)})});

export async function readBitgetListings(signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<VenueImport[]> {
  const items=new Map<string,z.infer<typeof schema>['data'][number]>();
  let cursor='';
  const seen=new Set<string>();
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(25_000)]);
  for(let page=0;page<4;page++) {
    const url=new URL('https://api.bitget.com/api/v3/public/annoucements');
    url.search=new URLSearchParams({language:'en_US',annType:'coin_listings',limit:'10',...(cursor?{cursor}:{})}).toString();
    const {data}=schema.parse(JSON.parse(await boundedRequest(url,deadline,fetcher,'Bitget',256_000)));
    for(const item of data) {
      const parsed=URL.parse(item.annUrl);
      if(!parsed||parsed.protocol!=='https:'||parsed.hostname!=='www.bitget.com'||parsed.username||parsed.password||parsed.port||
        !new RegExp('^/(?:en/)?support/articles/'+item.annId+'/?$').test(parsed.pathname)) throw Error('Bitget: некорректная ссылка статьи');
      if(item.annType==='coin_listings'&&['spot','futures'].includes(item.annSubType)&&eligibleTitle(item.annTitle)) items.set(item.annId,item);
    }
    const last=data.at(-1)?.annId;
    if(data.length<10||!last||seen.has(last)) break;
    seen.add(last);cursor=last;
  }
  const pending=[...items.values()];const result:VenueImport[]=[];
  for(let offset=0;offset<pending.length;offset+=3) {
    result.push(...await Promise.all(pending.slice(offset,offset+3).map(async item=>{
      const stamp=Number(item.cTime??item.createdTime);
      const announcement={id:'bitget:'+item.annId,url:'https://www.bitget.com/support/articles/'+item.annId,title:item.annTitle,publishTime:Number.isSafeInteger(stamp)&&stamp>0?stamp:null};
      try {
        const html=await boundedRequest(announcement.url,deadline,fetcher,'Bitget');
        const match=/<script\b[^>]*>\s*window\.__ZEUS_REACT_QUERY_STATE__\s*=\s*([\s\S]*?)<\/script>/i.exec(html);
        if(!match) throw Error('Bitget: тело статьи недоступно');
        const state=bodySchema.parse(JSON.parse(match[1].trim().replace(/;$/,'')));
        for(const query of state.queries) {
          const parsed=articleSchema.safeParse(query.state.data);
          if(parsed.success&&parsed.data.articleDetails.contentId===item.annId) return normalizeVenueBody(announcement,parsed.data.articleDetails.content);
        }
        throw Error('Bitget: статья не соответствует идентификатору');
      } catch {
        signal.throwIfAborted();
        return {announcement,events:[],review:'Не удалось загрузить содержимое статьи Bitget',articleUnavailable:true};
      }
    })));
  }
  return result;
}

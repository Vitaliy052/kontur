import {z} from 'zod';
import {candidate,parseEvents,readArticles,request} from './gate-okx-common.ts';
import type {OfficialImport} from './gate-okx-common.ts';
const entry=z.object({id:z.string().regex(/^[a-z0-9-]+$/).max(116),slug:z.string().regex(/^[a-z0-9-]+$/).max(200),title:z.string().min(1).max(1000),publishTime:z.number().int().positive().max(253402300799999)});
function index(html:string) {
  // OKX embeds JSON as a quoted argument. Parse data twice, never execute page JavaScript.
  for(const match of html.matchAll(/parseData\(("(?:[^"\\]|\\.)*")/g)) {
    try {const value=JSON.parse(JSON.parse(match[1]));const list=value?.appContext?.initialProps?.sectionData?.articleList?.list;
      if(list!==undefined)return z.array(entry).max(100).parse(list);
    }catch(error){if(error instanceof z.ZodError)throw error;}
  }
  throw Error('Некорректная страница анонсов OKX');
}
export async function readOkxListings(signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<OfficialImport[]> {
  const list=index(await request('https://www.okx.com/help/section/announcements-new-listings',signal,fetcher));
  const items=[...new Map(list.filter(x=>candidate(x.title)).slice(0,20).map(x=>[x.id,{
    id:'okx:'+x.id,url:'https://www.okx.com/help/'+x.slug,title:x.title,publishTime:x.publishTime,
  }])).values()];
  return readArticles(items,signal,fetcher,(item,html)=>{
    const article=/<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html)?.[1];
    if(!article)throw Error('Официальная статья OKX недоступна');
    return {announcement:item,...parseEvents(article,'okx',[item.title])};
  });
}

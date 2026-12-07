import {z} from 'zod';
import {candidate,parseEvents,readArticles,request} from './gate-okx-common.ts';
import type {OfficialImport} from './gate-okx-common.ts';
const entry=z.object({id:z.number().int().positive(),title:z.string().min(1).max(1000),release_timestamp:z.string().regex(/^\d{10}$/)});
function pageProps(html:string) {
  const match=/<script\b[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if(!match)throw Error('Некорректная страница анонсов Gate');
  return JSON.parse(match[1])?.props?.pageProps;
}
export async function readGateListings(signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<OfficialImport[]> {
  const feed=z.object({listData:z.object({list:z.array(entry).max(100)})}).parse(pageProps(await request('https://www.gate.com/announcements/newlisted',signal,fetcher)));
  const items=[...new Map(feed.listData.list.filter(x=>candidate(x.title)).slice(0,20).map(x=>[x.id,{
    id:'gate:'+x.id,url:'https://www.gate.com/announcements/article/'+x.id,title:x.title,publishTime:Number(x.release_timestamp)*1000,
  }])).values()];
  return readArticles(items,signal,fetcher,(item,html)=>{
    const detail=z.object({detail:z.object({id:z.number().int().positive(),title:z.string().min(1).max(1000),desc:z.string().min(1).max(500_000)})}).parse(pageProps(html)).detail;
    if('gate:'+detail.id!==item.id)throw Error('Статья Gate не соответствует анонсу');
    return {announcement:{...item,title:detail.title},...parseEvents(detail.desc,'gate',[item.title,detail.title])};
  });
}

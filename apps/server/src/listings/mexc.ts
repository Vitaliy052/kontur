import {boundedRequest,decode,eligibleTitle,normalizeVenueBody,plain} from './bitget-mexc-common.ts';
import type {VenueImport} from './bitget-mexc-common.ts';

// The official SSR listing cards contain full escaped article bodies, including launch tables.
// Reading these avoids extra article requests; never evaluate the Next.js hydration scripts.
export async function readMexcListings(signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<VenueImport[]> {
  const result=new Map<string,VenueImport>();
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(25_000)]);
  for(let page=1;page<=2;page++) {
    const url='https://www.mexc.com/announcements/new-listings'+(page===1?'':'?page='+page);
    const html=await boundedRequest(url,deadline,fetcher,'MEXC',3_000_000);
    const cards=[...html.matchAll(/<a\b[^>]*href="(\/announcements\/article\/(?:[^"<>\s/]+-)?(\d{5,30}))"[^>]*>\s*<h2\b[^>]*>([\s\S]*?)<\/h2>\s*<\/a>/gi)];
    if(!cards.length) throw Error('MEXC: структура официальной ленты изменилась или лента недоступна');
    for(let i=0;i<cards.length;i++) {
      const card=cards[i];const title=plain(card[3]);const id='mexc:'+card[2];
      if(!eligibleTitle(title)||result.has(id)) continue;
      const tail=html.slice(card.index!+card[0].length,cards[i+1]?.index??html.length);
      const time=/<time\b[^>]*dateTime="([^"]+)"/i.exec(tail)?.[1];
      const stamp=time?Date.parse(time):NaN;
      const announcement={id,url:new URL(card[1],'https://www.mexc.com').href,title,publishTime:Number.isFinite(stamp)?stamp:null};
      const excerpt=/<p\b[^>]*class="[^"]*\b\w+_excerpt\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(tail);
      if(!excerpt) {
        result.set(id,{announcement,events:[],review:'Тело статьи MEXC недоступно в официальной ленте',articleUnavailable:true});continue;
      }
      result.set(id,normalizeVenueBody(announcement,decode(excerpt[1])));
    }
    // Some upstream deployments repeat page 1. Deduplication keeps polling bounded.
    if(cards.length<10) break;
  }
  return [...result.values()];
}

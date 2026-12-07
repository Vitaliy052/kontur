import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {listingExchanges} from './venues.ts';
import type {Announcement,ImportResult,ListingExchange,ListingMarket,ListingTerms} from './normalize.ts';

export type ListingInput=ListingTerms&{
  exchange:ListingExchange; title:string; url:string; publishTime:number|null; announcementId:string;
};
export type Listing=ListingInput&{id:string; source:'manual'|'official'; version:number; updatedAt:number};
type Match=Listing&{linked:boolean};
type SyncState='available'|'partial'|'unavailable'|'waiting';
type SourceStatus={state:SyncState;lastSuccessAt:number|null;lastAttemptAt:number|null};
export type ListingCalendar={
  upcoming:Listing[]; archive:Listing[]; hasMoreArchive:boolean;
  reviews:(Announcement&{exchange:ListingExchange;reason:string;events:Listing[]})[];
  bybit:SourceStatus;
  binance:SourceStatus;
  sources?:Partial<Record<ListingExchange,SourceStatus>>;
};

const announced=(event:Listing,now:number)=>
  ['announced','postponed'].includes(event.status)&&(event.startsAt===null||event.startsAt>=now);
const undatedNoticeHorizon=30*86_400_000;
const publicStatus=`value->>'status' IN ('announced','postponed')
  AND CASE WHEN value->>'startsAt' IS NOT NULL THEN (value->>'startsAt')::bigint >= $1
    ELSE NOT (
      value->>'source'='official'
      AND COALESCE((value->>'publishTime')::bigint,(value->>'updatedAt')::bigint) < $1::bigint-${undatedNoticeHorizon}
    )
  END`;

export class ListingStore {
  private readonly pool:Pool;
  constructor(pool:Pool) {this.pool=pool;}

  private async transaction<T>(run:(client:PoolClient)=>Promise<T>):Promise<T> {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(38482064)');
      const result=await run(client);
      await client.query('COMMIT');
      return result;
    } catch(error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {client.release();}
  }

  async calendar(now:number,archiveOffset:number,filters:{exchange?:ListingExchange;market?:ListingMarket;month?:string}={}):Promise<ListingCalendar> {
    const filtered=' AND ($2::text IS NULL OR exchange=$2) AND ($3::text IS NULL OR market=$3)';
    const args=[now,filters.exchange??null,filters.market??null];
    // Calendar days use Moscow time (UTC+3), with an exclusive next-month bound.
    const monthly=filters.month!==undefined;
    let monthArgs:(number|string|null)[]=[];
    if(filters.month) {
      const [year,month]=filters.month.split('-').map(Number);
      const next=new Date(0);
      next.setUTCFullYear(year!,month!,1);next.setUTCHours(-3,0,0,0);
      monthArgs=[Date.parse(`${filters.month}-01T00:00:00+03:00`),next.getTime()];
    }
    const inMonth="(value->>'startsAt')::bigint >= $4 AND (value->>'startsAt')::bigint < $5";
    const [upcoming,archive,reviews,sync]=await Promise.all([
      this.pool.query<{value:Listing}>(`SELECT value FROM listing_events WHERE (${publicStatus})${filtered}
        ${monthly?`AND (value->>'startsAt' IS NULL OR (${inMonth}))`:''}
        ORDER BY (value->>'startsAt')::bigint NULLS LAST,(value->>'publishTime')::bigint DESC NULLS LAST,id ${monthly?'':'LIMIT 100'}`,
      [...args,...monthArgs]),
      this.pool.query<{value:Listing}>(`SELECT value FROM listing_events WHERE NOT (${publicStatus})${filtered}
        ${monthly?`AND (${inMonth})`:''}
        ORDER BY COALESCE((value->>'startsAt')::bigint,(value->>'publishTime')::bigint,(value->>'updatedAt')::bigint) DESC,id ${monthly?'':'LIMIT 31 OFFSET $4'}`,
      [...args,...(monthly?monthArgs:[archiveOffset])]),
      this.pool.query<ListingCalendar['reviews'][number]>(`SELECT article.id,article.url,article.title,article.exchange,
        article.publish_time::float8 AS "publishTime",article.review AS reason,
        COALESCE((SELECT jsonb_agg(event.value ORDER BY event.market,event.symbol) FROM listing_events event WHERE event.exchange=article.exchange
          AND (event.value->>'announcementId'=article.id OR EXISTS (SELECT FROM listing_event_announcements link
            WHERE link.event_id=event.id AND link.announcement_id=article.id))), '[]'::jsonb) AS events
        FROM listing_announcements article WHERE article.review IS NOT NULL AND article.reviewed_at IS NULL
        ORDER BY article.publish_time DESC NULLS LAST,article.id LIMIT 30`),
      this.pool.query<SourceStatus&{exchange:ListingExchange}>(`SELECT exchange,state,success_at::float8 AS "lastSuccessAt",
        attempted_at::float8 AS "lastAttemptAt" FROM listing_sync`),
    ]);
    function source(exchange:ListingExchange):SourceStatus {
      const checkpoint=sync.rows.find(row=>row.exchange===exchange);
      if(!checkpoint) return {state:'waiting',lastSuccessAt:null,lastAttemptAt:null};
      const {state,lastSuccessAt,lastAttemptAt}=checkpoint;
      const staleAfter=exchange==='binance'?10*60_000:3*60*60_000;
      return {state:lastAttemptAt!==null&&now-lastAttemptAt>staleAfter?'unavailable':state,lastSuccessAt,lastAttemptAt};
    }
    return {sources:Object.fromEntries(listingExchanges.map(exchange=>[exchange,source(exchange)])),upcoming:upcoming.rows.map(row=>row.value),archive:(monthly?archive.rows:archive.rows.slice(0,30)).map(row=>row.value),
      hasMoreArchive:!monthly&&archive.rows.length>30,reviews:reviews.rows,bybit:source('bybit'),binance:source('binance')};
  }

  async history(id:string) {
    const {rows}=await this.pool.query<{value:Listing;current:boolean}>(`SELECT value,true AS current FROM listing_events WHERE id=$1
      UNION ALL SELECT value,false AS current FROM listing_history WHERE event_id=$1 ORDER BY current DESC`,[id]);
    const current=rows.find(row=>row.current)?.value;
    return current ? {current,previous:rows.filter(row=>!row.current).map(row=>row.value).sort((a,b)=>b.version-a.version)} : null;
  }

  async pendingTrading(exchange:ListingExchange) {
    const {rows}=await this.pool.query<{market:ListingMarket;symbol:string}>(`SELECT DISTINCT market,symbol FROM listing_events
      WHERE exchange=$1 AND value->>'source'='official' AND value->>'status'='announced' AND value->>'startsAt' IS NULL`,[exchange]);
    return rows;
  }

  async reconcileTrading(exchange:ListingExchange,trading:{market:ListingMarket;symbol:string}[],now:number) {
    const live=new Set(trading.map(row=>row.market+'|'+row.symbol));
    if(!live.size) return;
    await this.transaction(async client=>{
      // Re-read under the same advisory lock as manual edits and article revisions.
      const {rows}=await client.query<{value:Listing}>(`SELECT value FROM listing_events WHERE exchange=$1
        AND value->>'source'='official' AND value->>'status'='announced' AND value->>'startsAt' IS NULL`,[exchange]);
      for(const {value} of rows) if(live.has(value.market+'|'+value.symbol)) {
        await this.save(client,{...value,status:'launched'},'official',now,value);
      }
    });
  }

  private async matches(client:PoolClient,input:ListingInput) {
    const {rows}=await client.query<{value:Listing;linked:boolean}>(`SELECT event.value,article.linked
      FROM listing_events event CROSS JOIN LATERAL (
        SELECT EXISTS(SELECT FROM listing_event_announcements link WHERE link.event_id=event.id AND link.announcement_id=$4)
          OR event.value->>'announcementId'=$4 AS linked
      ) article
      WHERE event.exchange=$1 AND ((event.market=$2 AND event.symbol=$3) OR (
        event.value->>'source'='manual' AND EXISTS (
          SELECT FROM listing_history history WHERE history.event_id=event.id
            AND history.value->>'market'=$2 AND history.value->>'symbol'=$3
            AND (article.linked OR history.value->>'announcementId'=$4)
        )
      ))`,
    [input.exchange,input.market,input.symbol,input.announcementId]);
    return rows.map(row=>({...row.value,linked:row.linked||row.value.market!==input.market||row.value.symbol!==input.symbol}));
  }

  private async save(client:PoolClient,input:ListingInput,source:Listing['source'],now:number,previous?:Listing):Promise<Listing> {
    const next={...input,id:previous?.id??randomUUID(),version:(previous?.version??0)+1,source,updatedAt:now};
    if(previous) {
      const entry:Listing={id:previous.id,exchange:previous.exchange,market:previous.market,symbol:previous.symbol,
        title:previous.title,url:previous.url,publishTime:previous.publishTime,announcementId:previous.announcementId,
        startsAt:previous.startsAt,depositsAt:previous.depositsAt,status:previous.status,
        source:previous.source,version:previous.version,updatedAt:previous.updatedAt};
      await client.query('INSERT INTO listing_history(event_id,version,value) VALUES($1,$2,$3)',[entry.id,entry.version,entry]);
      await client.query('UPDATE listing_events SET market=$2,symbol=$3,value=$4 WHERE id=$1',[next.id,next.market,next.symbol,next]);
    } else {
      await client.query('INSERT INTO listing_events(id,exchange,market,symbol,value) VALUES($1,$2,$3,$4,$5)',
        [next.id,next.exchange,next.market,next.symbol,next]);
    }
    return next;
  }

  async manual(input:ListingInput,now:number,editing?:{id:string;version:number}) {
    return this.transaction(async client=>{
      const previous=editing?(await client.query<{value:Listing}>('SELECT value FROM listing_events WHERE id=$1',[editing.id])).rows[0]?.value:undefined;
      if(editing&&!previous) return {result:'missing' as const};
      if(previous&&(previous.version!==editing?.version||previous.exchange!==input.exchange)) return {result:'conflict' as const};
      const matches=await this.matches(client,input);
      const duplicate=matches.some(event=>event.id!==previous?.id&&(event.announcementId===input.announcementId||event.linked||
        announced(event,now)||(event.startsAt!==null&&event.startsAt===input.startsAt)));
      if(duplicate) return {result:'conflict' as const};
      const listing=await this.save(client,input,'manual',now,previous);
      await this.markReviewed(client,input.announcementId,now);
      return {result:'saved' as const,listing};
    });
  }

  private async markReviewed(client:PoolClient,id:string,now:number) {
    return (await client.query('UPDATE listing_announcements SET reviewed_at=$2 WHERE id=$1',[id,now])).rowCount===1;
  }

  async dismiss(id:string,now:number) {
    return this.transaction(client=>this.markReviewed(client,id,now));
  }

  private async merge(client:PoolClient,input:ListingInput,now:number,indexOnly:boolean) {
    const matches=await this.matches(client,input);
    const sameArticle=matches.find(event=>event.linked||event.announcementId===input.announcementId);
    const sameTime=input.startsAt===null ? undefined : matches.find(event=>event.startsAt===input.startsAt);
    const pending=matches.filter(event=>announced(event,input.publishTime??now));
    const previous=sameArticle??sameTime??(pending.length===1?pending[0]:undefined);
    const changedStatus=input.status==='cancelled'||input.status==='postponed';
    if(!previous && (changedStatus||pending.length>1||(matches.length>0&&input.startsAt===null))) {
      return 'Не удалось однозначно найти исходную запись листинга';
    }
    // Record syndication for future revisions while keeping the original source visible.
    let next:Listing|Match|undefined=previous;
    if(!previous) next=await this.save(client,input,'official',now);
    else if(previous.source==='official') {
      const currentArticle=previous.announcementId===input.announcementId;
      const newer=input.publishTime!==null&&(previous.publishTime===null||input.publishTime>previous.publishTime);
      const weakerStatus=(previous.status==='launched'&&input.status==='announced'&&!newer)||indexOnly&&((input.status==='announced'&&previous.status!=='announced')||
        (input.status==='launched'&&!newer&&(previous.status==='postponed'||previous.status==='cancelled')));
      const canRevise=!weakerStatus&&(currentArticle||(newer&&(changedStatus||input.status==='launched'||
        (previous.status==='announced'&&previous.startsAt===null&&input.startsAt!==null))));
      const revision={...input,
        startsAt:indexOnly&&previous.status===input.status&&previous.startsAt!==null?previous.startsAt:
          input.startsAt??(input.status==='announced'||input.status==='launched'?previous.startsAt:null),
        depositsAt:input.depositsAt??previous.depositsAt};
      if(canRevise && (previous.status!==revision.status||previous.startsAt!==revision.startsAt||previous.depositsAt!==revision.depositsAt||
        (currentArticle&&(previous.title!==revision.title||previous.url!==revision.url||previous.publishTime!==revision.publishTime)))) {
        next=await this.save(client,revision,'official',now,previous);
      } else if(!currentArticle && !sameTime && previous.startsAt!==null && input.startsAt!==null &&
        previous.startsAt!==input.startsAt && input.status==='announced' && !sameArticle) {
        return 'У торговой пары уже есть листинг с другим временем';
      }
    }
    if(next) await client.query('INSERT INTO listing_event_announcements(event_id,announcement_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [next.id,input.announcementId]);
    return null;
  }

  async applyOfficial(exchange:ListingExchange,articles:(ImportResult&{articleUnavailable?:boolean})[],now:number) {
    await this.transaction(async client=>{
      const ordered=[...articles].sort((a,b)=>(a.announcement.publishTime??0)-(b.announcement.publishTime??0));
      for(const article of ordered) {
        const {announcement}=article;
        const {rows:[previous]}=await client.query<{review:string|null}>('SELECT review FROM listing_announcements WHERE id=$1',[announcement.id]);
        await client.query(`INSERT INTO listing_announcements(id,url,title,publish_time,review,exchange) VALUES($1,$2,$3,$4,NULL,$5)
          ON CONFLICT(id) DO UPDATE SET url=excluded.url,title=excluded.title,publish_time=COALESCE(excluded.publish_time,listing_announcements.publish_time)`,
          [announcement.id,announcement.url,announcement.title,announcement.publishTime,exchange]);
        let reason=article.review;
        for(const event of article.events) {
          const review=await this.merge(client,{...event,exchange,announcementId:announcement.id,
            url:announcement.url,title:announcement.title,publishTime:announcement.publishTime},now,article.articleUnavailable===true);
          reason??=review;
        }
        if(reason!==previous?.review) await client.query('UPDATE listing_announcements SET review=$2,reviewed_at=NULL WHERE id=$1',[announcement.id,reason]);
      }
      const state=articles.some(article=>article.articleUnavailable)?'partial':'available';
      await this.updateSync(client,exchange,now,state);
    });
  }

  private async updateSync(client:PoolClient,exchange:ListingExchange,now:number,state:Exclude<SyncState,'waiting'>) {
    await client.query(`INSERT INTO listing_sync(exchange,attempted_at,success_at,state) VALUES($1,$2,$3,$4)
      ON CONFLICT(exchange) DO UPDATE SET attempted_at=excluded.attempted_at,state=excluded.state,
      success_at=COALESCE(excluded.success_at,listing_sync.success_at) WHERE listing_sync.attempted_at<=excluded.attempted_at`,
    [exchange,now,state==='unavailable'?null:now,state]);
  }

  async sourceFailure(exchange:ListingExchange,now:number) {
    await this.transaction(client=>this.updateSync(client,exchange,now,'unavailable'));
  }
}

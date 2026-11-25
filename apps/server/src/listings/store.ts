import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import type {BybitImport} from './bybit.ts';
import type {Announcement,ListingExchange,ListingMarket,ListingTerms} from './normalize.ts';

export type ListingInput=ListingTerms&{
  exchange:ListingExchange; title:string; url:string; publishTime:number|null; announcementId:string;
};
export type Listing=ListingInput&{id:string; source:'manual'|'official'; version:number; updatedAt:number};
type Match=Listing&{linked:boolean};
type SyncState='available'|'partial'|'unavailable'|'waiting';
export type ListingCalendar={
  upcoming:Listing[]; archive:Listing[]; hasMoreArchive:boolean;
  reviews:(Announcement&{reason:string;events:Listing[]})[];
  bybit:{state:SyncState;lastSuccessAt:number|null;lastAttemptAt:number|null};
  binance:{state:'manual'};
};

const announced=(event:Listing,now:number)=>
  ['announced','postponed'].includes(event.status)&&(event.startsAt===null||event.startsAt>=now);
const publicStatus=`value->>'status' IN ('announced','postponed')
  AND ((value->>'startsAt')::bigint >= $1 OR value->>'startsAt' IS NULL)`;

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

  async calendar(now:number,archiveOffset:number,filters:{exchange?:ListingExchange;market?:ListingMarket}={}):Promise<ListingCalendar> {
    const filtered=' AND ($2::text IS NULL OR exchange=$2) AND ($3::text IS NULL OR market=$3)';
    const args=[now,filters.exchange??null,filters.market??null];
    const [upcoming,archive,reviews,sync]=await Promise.all([
      this.pool.query<{value:Listing}>(`SELECT value FROM listing_events WHERE (${publicStatus})${filtered}
        ORDER BY (value->>'startsAt')::bigint NULLS LAST,(value->>'publishTime')::bigint DESC NULLS LAST,id LIMIT 100`,args),
      this.pool.query<{value:Listing}>(`SELECT value FROM listing_events WHERE NOT (${publicStatus})${filtered}
        ORDER BY COALESCE((value->>'startsAt')::bigint,(value->>'publishTime')::bigint,(value->>'updatedAt')::bigint) DESC,id LIMIT 31 OFFSET $4`,
      [...args,archiveOffset]),
      this.pool.query<ListingCalendar['reviews'][number]>(`SELECT article.id,article.url,article.title,
        article.publish_time::float8 AS "publishTime",article.review AS reason,
        COALESCE((SELECT jsonb_agg(event.value ORDER BY event.market,event.symbol) FROM listing_events event WHERE event.exchange='bybit'
          AND (event.value->>'announcementId'=article.id OR EXISTS (SELECT FROM listing_event_announcements link
            WHERE link.event_id=event.id AND link.announcement_id=article.id))), '[]'::jsonb) AS events
        FROM listing_announcements article WHERE article.review IS NOT NULL AND article.reviewed_at IS NULL
        ORDER BY article.publish_time DESC NULLS LAST,article.id LIMIT 30`),
      this.pool.query<{state:SyncState;lastSuccessAt:number|null;lastAttemptAt:number}>(`SELECT state,success_at::float8 AS "lastSuccessAt",
        attempted_at::float8 AS "lastAttemptAt" FROM listing_sync WHERE exchange='bybit'`),
    ]);
    const checkpoint=sync.rows[0];
    const bybit=checkpoint?{...checkpoint,state:now-checkpoint.lastAttemptAt>3*60*60*1000?'unavailable' as const:checkpoint.state}
      : {state:'waiting' as const,lastSuccessAt:null,lastAttemptAt:null};
    return {upcoming:upcoming.rows.map(row=>row.value),archive:archive.rows.slice(0,30).map(row=>row.value),
      hasMoreArchive:archive.rows.length>30,reviews:reviews.rows,bybit,binance:{state:'manual'}};
  }

  async history(id:string) {
    const {rows}=await this.pool.query<{value:Listing;current:boolean}>(`SELECT value,true AS current FROM listing_events WHERE id=$1
      UNION ALL SELECT value,false AS current FROM listing_history WHERE event_id=$1 ORDER BY current DESC`,[id]);
    const current=rows.find(row=>row.current)?.value;
    return current ? {current,previous:rows.filter(row=>!row.current).map(row=>row.value).sort((a,b)=>b.version-a.version)} : null;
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
      if(input.exchange==='bybit') await this.markReviewed(client,input.announcementId,now);
      return {result:'saved' as const,listing};
    });
  }

  private async markReviewed(client:PoolClient,id:string,now:number) {
    return (await client.query('UPDATE listing_announcements SET reviewed_at=$2 WHERE id=$1',[id,now])).rowCount===1;
  }

  async dismiss(id:string,now:number) {
    return this.transaction(client=>this.markReviewed(client,id,now));
  }

  private async merge(client:PoolClient,input:ListingInput,now:number) {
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
      const canRevise=currentArticle||(newer&&(changedStatus||input.status==='launched'||
        (previous.status==='announced'&&previous.startsAt===null&&input.startsAt!==null)));
      const revision={...input,
        startsAt:input.startsAt??(input.status==='announced'||input.status==='launched'?previous.startsAt:null),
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

  async applyBybit(articles:BybitImport[],now:number) {
    await this.transaction(async client=>{
      const ordered=[...articles].sort((a,b)=>(a.announcement.publishTime??0)-(b.announcement.publishTime??0));
      for(const article of ordered) {
        const {announcement}=article;
        const {rows:[previous]}=await client.query<{review:string|null}>('SELECT review FROM listing_announcements WHERE id=$1',[announcement.id]);
        await client.query(`INSERT INTO listing_announcements(id,url,title,publish_time,review) VALUES($1,$2,$3,$4,NULL)
          ON CONFLICT(id) DO UPDATE SET url=excluded.url,title=excluded.title,publish_time=COALESCE(excluded.publish_time,listing_announcements.publish_time)`,
        [announcement.id,announcement.url,announcement.title,announcement.publishTime]);
        let reason=article.review;
        for(const event of article.events) {
          const review=await this.merge(client,{...event,exchange:'bybit',announcementId:announcement.id,
            url:announcement.url,title:announcement.title,publishTime:announcement.publishTime},now);
          reason??=review;
        }
        if(reason!==previous?.review) await client.query('UPDATE listing_announcements SET review=$2,reviewed_at=NULL WHERE id=$1',[announcement.id,reason]);
      }
      const failedArticles=articles.filter(article=>article.articleUnavailable).length;
      const state=failedArticles===0?'available':failedArticles===articles.length?'unavailable':'partial';
      await this.updateSync(client,now,state);
    });
  }

  private async updateSync(client:PoolClient,now:number,state:Exclude<SyncState,'waiting'>) {
    await client.query(`INSERT INTO listing_sync(exchange,attempted_at,success_at,state) VALUES('bybit',$1,$2,$3)
      ON CONFLICT(exchange) DO UPDATE SET attempted_at=excluded.attempted_at,state=excluded.state,
      success_at=COALESCE(excluded.success_at,listing_sync.success_at) WHERE listing_sync.attempted_at<=excluded.attempted_at`,
    [now,state==='available'?now:null,state]);
  }

  async bybitFailure(now:number) {
    await this.transaction(client=>this.updateSync(client,now,'unavailable'));
  }
}

import {randomUUID,createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import type {WriterPools} from './pools.ts';
import {BarWriter} from './bar-writer.ts';
import type {Session} from '../api/app.ts';
import {checkCatalogue} from '../market/universe.ts';
import type {Bar,Exchange,Instrument} from '../../../../packages/contracts/src/market.ts';
import type {RuleId,Settings,SettingsVersion,Workspace} from '../../../../packages/contracts/src/settings.ts';
import {storedDensitySchema} from '../../../../packages/contracts/src/density.ts';
import {settingsSchema} from '../../../../packages/contracts/src/settings.ts';
import type {Candidate,ChartOiPoint,LiqPoint,OiPoint,Signal} from '../../../../packages/contracts/src/wire.ts';
import {createPump} from '../rules/pump.ts';
import type {PumpEpisode} from '../rules/pump.ts';

import {signalRetentionMs} from '../../../../packages/contracts/src/wire.ts';
export {signalRetentionMs};
const storedSettingsSchema=settingsSchema.strip().extend({density:storedDensitySchema.optional()});

export type NatrReading={id:string;before:number;value:number};
type Baseline={id:string;rule:RuleId;active:boolean};
type CommitSettings=(effectiveAt:number,baselines:Baseline[])=>Promise<SettingsVersion>;

function retryableSignalError(error:unknown){
  if(!(error instanceof Error))return false;
  const code=(error as NodeJS.ErrnoException).code;
  if(code)return ['40001','40P01','55P03','08003','08006','08007','57P01','ECONNRESET','EPIPE','ETIMEDOUT'].includes(code);
  // pg may reject a disconnected client or timed-out query without SQLSTATE.
  return /^(Connection terminated|Query read timeout|timeout exceeded when trying to connect)/i.test(error.message);
}

export class Store {
  readonly pool:Pool;
  private marketReads=new Map<string,{expires:number;value:Promise<unknown>}>();
  private chartReads=new Map<string,Promise<unknown>>();
  private chartReadVersion=0;
  readonly chartReadStats={builds:0,joins:0,panelsBuilds:0,gapsBuilds:0};
  private readonly writers?:WriterPools;
  private readonly barWriters:Record<Exchange,BarWriter>;
  constructor(pool:Pool,writers?:WriterPools) {
    this.pool=pool;this.writers=writers;
    this.barWriters={binance:new BarWriter(pool),bybit:new BarWriter(pool)};
  }
  get crossingPool(){return this.writers?.crossings??this.pool;}
  private marketPool(id:string){
    if(!this.writers)return this.pool;
    return id.startsWith('binance:')?this.writers.binance:this.writers.bybit;
  }
  private async publicChartRead<T>(key:string,load:()=>Promise<T>):Promise<T> {
    if(process.env.SHARED_CHART_HISTORY==='0')return load();
    const versioned=this.chartReadVersion+'|'+key;
    const hit=this.chartReads.get(versioned);
    if(hit){this.chartReadStats.joins++;return structuredClone(await hit) as T;}
    this.chartReadStats.builds++;
    if(key.startsWith('panels|'))this.chartReadStats.panelsBuilds++;
    if(key.startsWith('gaps|'))this.chartReadStats.gapsBuilds++;
    const work=Promise.resolve().then(load);
    // Merge concurrent reads only: settled panels cannot hide a new observation.
    if(this.chartReads.size<128)this.chartReads.set(versioned,work);
    try {return structuredClone(await work);}finally {if(this.chartReads.get(versioned)===work)this.chartReads.delete(versioned);}
  }

  private marketRead<T>(key:string,load:()=>Promise<T>):Promise<T> {
    const hit=this.marketReads.get(key);
    if(hit&&Date.now()<hit.expires) return hit.value as Promise<T>;
    const entry={expires:Infinity,value:Promise.resolve().then(load)};
    this.marketReads.set(key,entry);
    if(this.marketReads.size>128)this.marketReads.delete(this.marketReads.keys().next().value!);
    void entry.value.then(()=>{entry.expires=Date.now()+1000;},()=>{
      if(this.marketReads.get(key)===entry)this.marketReads.delete(key);
    });
    return entry.value;
  }

  async transaction<T>(run:(client:PoolClient)=>Promise<T>,pool=this.pool):Promise<T> {
    const client=await pool.connect();
    let discard=false;
    try {
      await client.query('BEGIN');
      const result=await run(client);
      await client.query('COMMIT');
      return result;
    } catch(error) {
      await client.query('ROLLBACK').catch(()=>{discard=true;});
      throw error;
    } finally {client.release(discard);}
  }
  async getSession(token:string):Promise<Session|null> {
    const {rows}=await this.pool.query('SELECT expires_at,csrf FROM sessions WHERE token_hash=$1 AND expires_at>$2',[token,Date.now()]);
    return rows.length?{expiresAt:Number(rows[0].expires_at),csrf:rows[0].csrf}:null;
  }
  async saveSession(token:string, session:Session) {
    await this.pool.query('DELETE FROM sessions WHERE expires_at<=$1',[Date.now()]);
    await this.pool.query('INSERT INTO sessions(token_hash,expires_at,csrf) VALUES($1,$2,$3)',[token,session.expiresAt,session.csrf]);
  }
  async deleteSession(token:string) {
    await this.pool.query('DELETE FROM sessions WHERE token_hash=$1',[token]);
  }
  async deleteAllSessions() {
    const result=await this.pool.query('DELETE FROM sessions');
    return result.rowCount??0;
  }
  async currentSettings():Promise<SettingsVersion> {
    const {rows:[row]}=await this.pool.query('SELECT * FROM settings_versions ORDER BY version DESC LIMIT 1');
    return {version:row.version,effectiveAt:Number(row.effective_at),value:storedSettingsSchema.parse(row.value)};
  }
  updateSettings(expected:number,value:Settings,effectiveAt:number,baselines:Baseline[]=[]) {
    return this.withSettingsWrite(expected,value,commit=>commit(effectiveAt,baselines));
  }
  // Acquire the connection and the version lock before pausing market events.
  // The caller must keep its barrier through COMMIT and the in-memory switch.
  async withSettingsWrite(expected:number,value:Settings,apply:(commit:CommitSettings)=>Promise<SettingsVersion>) {
    const client=await this.pool.connect();
    let committed=false;
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(38482057)');
      // Bound lock waits for this change only, including detector row updates.
      await client.query("SET LOCAL lock_timeout = '1s'");
      const {rows:[row]}=await client.query('SELECT version FROM settings_versions ORDER BY version DESC LIMIT 1');
      if(row.version!==expected)return null;
      // Wait for conflicting table maintenance before taking the engine barrier.
      // ROW EXCLUSIVE remains compatible with ordinary reads and writes.
      await client.query('LOCK TABLE settings_versions IN ROW EXCLUSIVE MODE');
      const version=expected+1;
      return await apply(async(effectiveAt,baselines)=>{
        await client.query('INSERT INTO settings_versions(version,effective_at,value) VALUES($1,$2,$3)',[version,effectiveAt,value]);
        if(baselines.length) await client.query(`INSERT INTO detector_state(instrument_id,rule_id,active)
          SELECT id,rule,active FROM jsonb_to_recordset($1::jsonb) AS states(id text,rule text,active boolean)
          ON CONFLICT(instrument_id,rule_id) DO UPDATE SET active=excluded.active`,[JSON.stringify(baselines)]);
        await client.query('COMMIT');
        committed=true;
        return {version,effectiveAt,value};
      });
    } finally {
      if(!committed)await client.query('ROLLBACK').catch(()=>{});
      client.release();
    }
  }
  async workspace():Promise<{version:number;value:Workspace}> {
    const {rows:[row]}=await this.pool.query('SELECT version,value FROM workspace');
    return row;
  }
  async updateWorkspace(expected:number,value:Workspace) {
    const {rows}=await this.pool.query('UPDATE workspace SET value=$2,version=version+1 WHERE version=$1 RETURNING version,value',[expected,value]);
    return rows[0]??null;
  }
  async commit(candidate:Candidate,ctx:Bar[],cooldownSec:number,panels:{oi:OiPoint[];liq:LiqPoint[]}={oi:[],liq:[]},
      pump?:{p0:string;price:string;config:Settings['pump']}):Promise<Signal|null> {
    let id:string|undefined;
    const attempt=()=>this.transaction(async client=>{
      const c=candidate;
      await client.query('INSERT INTO detector_state(instrument_id,rule_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[c.instrumentId,c.ruleId]);
      const {rows:[state]}=await client.query('SELECT last_at,last_episode FROM detector_state WHERE instrument_id=$1 AND rule_id=$2 FOR UPDATE',[c.instrumentId,c.ruleId]);
      // Waiting for the detector row also waits for the first transaction
      // to finish. Only our UUID can prove a lost COMMIT reply was a success.
      if(id){
        const {rows:[saved]}=await client.query('SELECT value FROM signals WHERE id=$1',[id]);
        if(saved)return saved.value as Signal;
      }
      const previousAt=state.last_at===null?null:Number(state.last_at);
      if(state.last_episode===c.episodeKey || (previousAt!==null && c.marketAt<previousAt+cooldownSec*1000)) return null;
      if(pump) {
        const {rows:[episode]}=await client.query('SELECT closed_at,value FROM pump_episodes WHERE instrument_id=$1 ORDER BY opened_at DESC LIMIT 1',[c.instrumentId]);
        if(episode && (episode.closed_at===null||episode.value.coolUntil>c.marketAt)) return null;
      }
      const duplicate=await client.query('SELECT 1 FROM signals WHERE instrument_id=$1 AND rule_id=$2 AND episode_key=$3',[c.instrumentId,c.ruleId,c.episodeKey]);
      if(duplicate.rowCount) return null;
      const {rows:[count]}=await client.query('SELECT count(*) FROM signals WHERE instrument_id=$1 AND rule_id=$2 AND market_at BETWEEN $3 AND $4',
        [c.instrumentId,c.ruleId,c.marketAt-86400000,c.marketAt]);
      id??=randomUUID();
      // Keep instrument-specific work outside the shared counter lock. Since
      // migration 007, a pump and its signal can be inserted in either order
      // within the same transaction. Both roll back if publication fails.
      if(pump) {
        const episode=createPump(id,c.instrumentId,c.marketAt,pump.p0,pump.price,pump.config);
        await client.query('INSERT INTO pump_episodes(id,instrument_id,opened_at,value) VALUES($1,$2,$3,$4)',[id,c.instrumentId,c.marketAt,episode]);
      }
      await client.query('UPDATE detector_state SET last_at=$3,last_episode=$4,active=true WHERE instrument_id=$1 AND rule_id=$2',
        [c.instrumentId,c.ruleId,c.marketAt,c.episodeKey]);
      const value={...c,id,createdAt:Date.now(),previousAt,count24h:Number(count.count)+1};
      // Assign the cursor and append the event in the last statement before
      // COMMIT. A plain sequence would expose holes and out-of-order commits.
      const {rows:[saved]}=await client.query(`WITH counter AS (UPDATE feed_counter SET seq=seq+1 RETURNING seq)
        INSERT INTO signals(id,seq,instrument_id,rule_id,episode_key,market_at,settings_version,value,context,panel_context)
        SELECT $1,seq,$2,$3,$4,$5,$6,$7::jsonb||jsonb_build_object('seq',seq),$8::jsonb,$9::jsonb
        FROM counter RETURNING seq`,
        [id,c.instrumentId,c.ruleId,c.episodeKey,c.marketAt,c.settingsVersion,value,JSON.stringify(ctx),JSON.stringify(panels)]);
      return {...value,seq:Number(saved.seq)};
    },this.marketPool(candidate.instrumentId));
    try{return await attempt();}
    catch(error){
      if(!retryableSignalError(error))throw error;
      return attempt();
    }
  }
  async feed(afterSeq:number,limit:number):Promise<Signal[]> {
    const {rows}=await this.pool.query('SELECT value FROM signals WHERE seq>$1 ORDER BY seq LIMIT $2',[afterSeq,limit]);
    return rows.map(row=>row.value);
  }
  async feedCursor() {
    const {rows:[row]}=await this.pool.query('SELECT seq FROM feed_counter');
    return Number(row.seq);
  }
  async screenerSignals():Promise<{cursor:number;signals:Signal[];signalAlternatives:Signal[]}> {
    const {rows:[row]}=await this.pool.query(`SELECT (SELECT seq FROM feed_counter) AS seq,
      COALESCE((SELECT jsonb_agg(value ORDER BY seq DESC) FROM
        (SELECT DISTINCT ON(instrument_id,rule_id) value,seq FROM signals ORDER BY instrument_id,rule_id,seq DESC) picked),'[]') AS signals`);
    const seen=new Set<string>();
    const signals:Signal[]=[],signalAlternatives:Signal[]=[];
    for(const signal of row.signals as Signal[]) {
      if(seen.has(signal.instrumentId)) signalAlternatives.push(signal);
      else signals.push(signal);
      seen.add(signal.instrumentId);
    }
    return {cursor:Number(row.seq),signals,signalAlternatives};
  }
  async bars(instrumentId:string,before:number,limit:number):Promise<Bar[]> {
    const bars=await this.marketRead(`bars|${instrumentId}|${before}|${limit}`,async()=>{
      const {rows}=await this.pool.query('SELECT value FROM bars WHERE instrument_id=$1 AND open_at<$2 ORDER BY open_at DESC LIMIT $3',[instrumentId,before,limit]);
      return rows.reverse().map(row=>row.value as Bar);
    });
    return bars.map(bar=>({...bar}));
  }
  async chartInstrument(id:string):Promise<{tickSize:string;status:string;turnover24h:string|null;priceChange24h:number|null}|undefined> {
    const row=await this.marketRead(`instrument|${id}`,async()=>{
      const {rows:[row]}=await this.pool.query(`SELECT value->>'tickSize' AS "tickSize",status,
      value->>'turnover24h' AS "turnover24h",value->'priceChange24h' AS "priceChange24h" FROM instruments WHERE id=$1`,[id]);
      return row;
    });
    return row&&{...row};
  }
  async saveBars(instrumentId:string,bars:Bar[],retry=false) {
    if(!bars.length)return;
    const writer=this.barWriters[instrumentId.startsWith('binance:')?'binance':'bybit'];
    await writer.save(instrumentId,bars,retry);
    for(const key of this.marketReads.keys())if(key.startsWith(`bars|${instrumentId}|`))this.marketReads.delete(key);
  }
  async markers(instrumentId:string,since:number,until:number):Promise<Signal[]> {
    const {rows}=await this.pool.query('SELECT value FROM signals WHERE instrument_id=$1 AND market_at >= $2 AND market_at < $3 ORDER BY seq',
      [instrumentId,since,until]);
    return rows.map(row=>row.value);
  }
  async gap(exchange:Exchange,startAt:number,endAt:number,reason:string,instrumentId?:string) {
    this.chartReadVersion++;
    await this.pool.query('INSERT INTO coverage_gaps(exchange,start_at,end_at,reason,instrument_id) VALUES($1,$2,$3,$4,$5)',
      [exchange,startAt,endAt,reason,instrumentId]);
    this.chartReadVersion++;
  }
  async groupGap(exchange:Exchange,startAt:number,endAt:number,reason:string,ids:string[]) {
    this.chartReadVersion++;
    if(!ids.length) return;
    await this.pool.query(`INSERT INTO coverage_gaps(exchange,start_at,end_at,reason,instrument_id)
      SELECT $1,$2,$3,$4,id FROM unnest($5::text[]) AS group_ids(id)`,[exchange,startAt,endAt,reason,ids]);
    this.chartReadVersion++;
  }
  async gaps(id:string,from:number,to:number) {
    return this.publicChartRead(`gaps|${id}|${from}|${to}`,()=>this.readGaps(id,from,to));
  }
  private async readGaps(id:string,from:number,to:number) {
    const {rows}=await this.pool.query(`SELECT start_at,end_at,reason FROM coverage_gaps WHERE exchange=split_part($1,':',1)
      AND (instrument_id IS NULL OR instrument_id=$1) AND end_at>=$2 AND start_at<$3 ORDER BY start_at DESC LIMIT 30`,[id,from,to]);
    return rows.map(row=>({startAt:Number(row.start_at),endAt:Number(row.end_at),reason:String(row.reason)}));
  }
  async saveInstruments(exchange:Exchange, instruments:Instrument[]) {
    await this.transaction(async client=>{
      const {rows:[current]}=await client.query("SELECT count(*)::int AS count FROM instruments WHERE split_part(id,':',1)=$1 AND status='trading'",[exchange]);
      checkCatalogue(instruments.length,current.count);
      const data=JSON.stringify(instruments);
      await client.query(`UPDATE instruments SET status='inactive' WHERE split_part(id,':',1)=$1 AND status='trading'
        AND id NOT IN (SELECT value->>'id' FROM jsonb_array_elements($2::jsonb) AS elements(value))`,[exchange,data]);
      await client.query(`INSERT INTO instruments(id,value,first_seen,last_seen)
        SELECT value->>'id',value,(value->>'updatedAt')::bigint,(value->>'updatedAt')::bigint
        FROM jsonb_array_elements($1::jsonb) AS elements(value)
        ON CONFLICT(id) DO UPDATE SET value=excluded.value,status='trading',last_seen=excluded.last_seen`,[data]);
    });
    for(const key of this.marketReads.keys())if(key.startsWith('instrument|')||key.startsWith('watchlist|'))this.marketReads.delete(key);
  }
  async listInstruments(query:string) {
    const {rows}=await this.pool.query("SELECT value,status FROM instruments WHERE value->>'symbol' LIKE $1 ORDER BY status DESC,(value->>'symbol'=$2) DESC,value->>'symbol' LIMIT 50",
      [query+'%',query]);
    return rows;
  }
  async readNatr(from:number,until:number):Promise<NatrReading[]> {
    const {rows}=await this.pool.query(`SELECT instrument_id AS id,closed_at::float8 AS "before",value
      FROM watchlist_natr WHERE closed_at BETWEEN $1 AND $2`,[from,until]);
    return rows;
  }
  async saveNatr(readings:NatrReading[]) {
    if(!readings.length)return;
    await this.pool.query(`INSERT INTO watchlist_natr(instrument_id,closed_at,value)
      SELECT id,"before",value FROM jsonb_to_recordset($1::jsonb) AS r(id text,"before" bigint,value float8)
      ON CONFLICT(instrument_id) DO UPDATE SET closed_at=excluded.closed_at,value=excluded.value
      WHERE watchlist_natr.closed_at<excluded.closed_at`,[JSON.stringify(readings)]);
  }
  async watchlist(exchange:Exchange):Promise<Instrument[]> {
    const market=await this.marketRead(`watchlist|${exchange}`,async()=>{
      const {rows}=await this.pool.query(`SELECT value FROM instruments WHERE status='trading' AND split_part(id,':',1)=$1
      ORDER BY (value->>'turnover24h')::numeric DESC NULLS LAST,id`,[exchange]);
      return rows.map(row=>row.value as Instrument);
    });
    return market.map(instrument=>({...instrument}));
  }
  async activeRules(id:string):Promise<RuleId[]> {
    const {rows}=await this.pool.query("SELECT rule_id FROM detector_state WHERE instrument_id=$1 AND active AND rule_id NOT IN ('volume','pump')",[id]);
    return rows.map(row=>row.rule_id);
  }
  async setActive(id:string,rule:RuleId,value:boolean) {
    await this.marketPool(id).query(`INSERT INTO detector_state(instrument_id,rule_id,active) VALUES($1,$2,$3)
      ON CONFLICT(instrument_id,rule_id) DO UPDATE SET active=excluded.active`,[id,rule,value]);
  }
  private async liquidationPoints(id:string,from:number,before:number):Promise<LiqPoint[]> {
    const {rows}=await this.pool.query('SELECT value FROM liquidation_buckets WHERE instrument_id=$1 AND at>=$2 AND at<$3 ORDER BY at LIMIT 20000',
      [id,from,before]);
    return rows.map(row=>row.value);
  }
  async loadPanels(id:string,from:number,before:number):Promise<{oi:OiPoint[];liq:LiqPoint[]}> {
    const [oi,liq]=await Promise.all([
      // Keep every sparse observation. For dense recovery windows keep the last point of each group.
      this.pool.query(`SELECT DISTINCT ON (slot) value FROM (
        SELECT at,value,ntile(20000) OVER (ORDER BY at) AS slot
        FROM oi_samples WHERE instrument_id=$1 AND at>=$2 AND at<$3
      ) samples ORDER BY slot,at DESC`,[id,from,before]),
      this.liquidationPoints(id,from,before),
    ]);
    return {oi:oi.rows.map(x=>x.value),liq};
  }
  async loadChartPanels(id:string,from:number,before:number,step:number,live:{oi:OiPoint[];liq:LiqPoint[]},aggregateLiquidations=true)
    :Promise<{oi:ChartOiPoint[];liq:LiqPoint[]}> {
    const context=createHash('sha256').update(JSON.stringify(live)).digest('hex');
    return this.publicChartRead(`panels|${id}|${from}|${before}|${step}|${aggregateLiquidations}|${context}`,
      ()=>this.readChartPanels(id,from,before,step,live,aggregateLiquidations));
  }
  private async readChartPanels(id:string,from:number,before:number,step:number,live:{oi:OiPoint[];liq:LiqPoint[]},aggregateLiquidations:boolean)
    :Promise<{oi:ChartOiPoint[];liq:LiqPoint[]}> {
    const [oi,liq]=await Promise.all([
      this.pool.query(`WITH samples AS (
        SELECT at,value,false AS live FROM oi_samples WHERE instrument_id=$1 AND at>=$2 AND at<$3
        UNION ALL SELECT (point->>'time')::bigint,point,true FROM jsonb_array_elements($5::jsonb) AS rows(point)
      ), points AS (
        SELECT DISTINCT ON (at) at,value FROM samples ORDER BY at,live DESC
      ), spans AS (
        SELECT min(at) AS first_at,max(at) AS last_at,min((value->>'base')::numeric)::text AS low,
          max((value->>'base')::numeric)::text AS high FROM points GROUP BY at/$4::bigint
      )
      SELECT closing.value,spans.first_at,opening.value->>'base' AS open,spans.low,spans.high
      FROM spans JOIN points opening ON opening.at=spans.first_at JOIN points closing ON closing.at=spans.last_at
      ORDER BY spans.last_at`,[id,from,before,step,JSON.stringify(live.oi)]),
      aggregateLiquidations?this.pool.query(`WITH samples AS (
        SELECT at,value,false AS live FROM liquidation_buckets WHERE instrument_id=$1 AND at>=$2 AND at<$3
        UNION ALL SELECT (point->>'time')::bigint,point,true FROM jsonb_array_elements($5::jsonb) AS rows(point)
      ), minutes AS (
        SELECT DISTINCT ON (at) at,value FROM samples ORDER BY at,live DESC
      )
      SELECT (at/$4::bigint)*$4::bigint AS time,
        sum((value->>'long')::numeric)::text AS long,sum((value->>'short')::numeric)::text AS short
      FROM minutes GROUP BY at/$4::bigint ORDER BY time`,[id,from,before,step,JSON.stringify(live.liq)])
        .then(({rows})=>rows.map(row=>({time:Number(row.time),long:row.long,short:row.short}))):this.liquidationPoints(id,from,before),
    ]);
    return {oi:oi.rows.map(row=>({...row.value,span:{firstAt:Number(row.first_at),open:row.open,low:row.low,high:row.high}})),liq};
  }
  async savePanels(oi:Map<string,OiPoint>,liq:Map<string,LiqPoint>) {
    this.chartReadVersion++;
    const queries=[];
    if(oi.size) queries.push(this.pool.query(`INSERT INTO oi_samples(instrument_id,at,value) SELECT value->>'id',(value->'point'->>'time')::bigint,value->'point'
      FROM jsonb_array_elements($1::jsonb) AS elements(value)
      ON CONFLICT(instrument_id,at) DO UPDATE SET value=excluded.value`,
      [JSON.stringify([...oi].map(([key,point])=>({id:key.split('|')[0],point})))]));
    if(liq.size) queries.push(this.pool.query(`INSERT INTO liquidation_buckets(instrument_id,at,value) SELECT value->>'id',(value->'point'->>'time')::bigint,value->'point'
      FROM jsonb_array_elements($1::jsonb) AS elements(value)
      ON CONFLICT(instrument_id,at) DO UPDATE SET value=excluded.value`,
      [JSON.stringify([...liq].map(([key,point])=>({id:key.split('|')[0],point})))]));
    const results=await Promise.allSettled(queries);
    for(const result of results)if(result.status==='rejected')throw result.reason;
    this.chartReadVersion++;
  }
  async openPumps():Promise<PumpEpisode[]> {
    const {rows}=await this.pool.query('SELECT value FROM pump_episodes WHERE closed_at IS NULL');
    return rows.map(x=>x.value);
  }
  async savePump(episode:PumpEpisode) {
    await this.marketPool(episode.instrumentId).query('UPDATE pump_episodes SET value=$2,closed_at=$3 WHERE id=$1 AND closed_at IS NULL',[episode.id,episode,episode.closedAt]);
  }
  async pumpCooldown(id:string) {
    const {rows:[row]}=await this.marketPool(id).query('SELECT value FROM pump_episodes WHERE instrument_id=$1 ORDER BY opened_at DESC LIMIT 1',[id]);
    return (row?.value?.coolUntil??0) as number;
  }
  async pruneSignals(now:number) {
    await this.pool.query(`WITH expired_episodes AS (
      DELETE FROM pump_episodes WHERE opened_at<$1 AND closed_at IS NOT NULL
        AND (value->>'coolUntil')::bigint<=$2
    ) DELETE FROM signals WHERE market_at<$1`,[now-signalRetentionMs,now]);
  }
  async prune(now:number,barDays:number,panelDays:number) {
    const day=86400_000;
    await this.pool.query('DELETE FROM bars WHERE open_at<$1',[now-barDays*day]);
    await this.pool.query('DELETE FROM oi_samples WHERE at<$1',[now-panelDays*day]);
    await this.pool.query('DELETE FROM liquidation_buckets WHERE at<$1',[now-panelDays*day]);
    // Archive charts can still fetch 30 days of candles when local retention is shorter.
    const historyDays=Math.max(30,barDays,panelDays);
    await this.pool.query('DELETE FROM coverage_gaps WHERE end_at<$1',[now-historyDays*day]);
    await this.pool.query("DELETE FROM price_alert_events WHERE created_at<$1 AND telegram_status<>'pending'",[now-30*day]);
    // Drawings belong to the owner. Remove detector state only for instruments actually deleted.
    await this.pool.query(`WITH retired AS (
      DELETE FROM instruments i WHERE i.status='inactive' AND i.last_seen<$1
        AND NOT EXISTS (SELECT FROM workspace WHERE (value->'pins') ? i.id)
        AND NOT EXISTS (SELECT FROM drawings WHERE instrument_id=i.id)
        AND NOT EXISTS (SELECT FROM price_alerts WHERE instrument_id=i.id AND enabled)
        AND NOT EXISTS (SELECT FROM price_alert_events WHERE instrument_id=i.id AND telegram_status='pending')
        AND NOT EXISTS (SELECT FROM pump_episodes WHERE instrument_id=i.id)
        AND NOT EXISTS (SELECT FROM detector_state WHERE instrument_id=i.id AND last_at>=$1)
      RETURNING id
    ) DELETE FROM detector_state d USING retired WHERE d.instrument_id=retired.id`,[now-Math.max(90,historyDays)*day]);
  }
}

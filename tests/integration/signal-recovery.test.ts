import {expect,it} from 'vitest';
import type {Pool} from 'pg';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {epoch,history,instrument,scenario} from '../../tools/replay/scaling-fixtures.ts';
import type {Candidate} from '../../packages/contracts/src/wire.ts';

const candidate:Candidate={instrumentId:instrument,marketAt:epoch,receivedAt:epoch+1,ruleId:'volume',
  episodeKey:'first',settingsVersion:1,evidence:{turnover:'400000'}};

it('lets Bybit commit while a Binance pump write waits for a table lock',async()=>{
  const {pool}=await testDatabase('pump_lock');
  const lock=await pool.connect(),store=new Store(pool);
  const other='bybit:usdt-perp:OTHERUSDT';
  const writes:Promise<unknown>[]=[];
  try{
    await lock.query('BEGIN');
    await lock.query('LOCK TABLE pump_episodes IN SHARE MODE');
    const pump=store.commit({...candidate,ruleId:'pump'},[],0,undefined,
      {price:'130',p0:'100',config:scenario('pump').value.pump});
    writes.push(pump);
    await expect.poll(async()=>Number((await pool.query(
      "SELECT count(*) FROM pg_locks WHERE relation='pump_episodes'::regclass AND NOT granted")).rows[0].count)).toBe(1);
    const independent=store.commit({...candidate,instrumentId:other},[],0);
    writes.push(independent);
    await expect.poll(()=>store.feedCursor(),{timeout:1500}).toBe(1);
    expect(await independent).toMatchObject({instrumentId:other,seq:1});
    await lock.query('COMMIT');
    expect(await pump).toMatchObject({instrumentId:instrument,seq:2});
    expect(await store.feed(0,10)).toEqual([await independent,await pump]);
  }finally{lock.release(true);await Promise.allSettled(writes);await pool.end();}
},10000);

it('rolls back the pump and detector state when the final signal insert fails',async()=>{
  const {pool}=await testDatabase('pump_rollback');
  const store=new Store(pool);
  const input={...candidate,ruleId:'pump' as const};
  const pump={price:'130',p0:'100',config:scenario('pump').value.pump};
  try{
    await expect(store.commit({...input,settingsVersion:999},[],0,undefined,pump)).rejects.toMatchObject({code:'23503'});
    expect(await store.feedCursor()).toBe(0);
    expect(await store.openPumps()).toEqual([]);
    expect(await store.activeRules(instrument)).toEqual([]);
    const signal=await store.commit(input,[],0,undefined,pump);
    expect(signal?.seq).toBe(1);
    expect(await store.openPumps()).toMatchObject([{id:signal?.id}]);
  }finally{await pool.end();}
});

it('recovers the exact committed signal after a lost reply and continues tracking its pump',async()=>{
  const {pool}=await testDatabase('lost_signal');
  const published:string[]=[];
  let lost=false;
  const store=new Store({
    query:pool.query.bind(pool),
    connect:async()=>{
      const client=await pool.connect();
      return {release:(discard?:boolean)=>client.release(discard),query:async(sql:string,args?:unknown[])=>{
        const result=await client.query(sql,args);
        if(!lost&&sql==='COMMIT'){
          lost=true;
          throw Object.assign(Error('lost COMMIT reply'),{code:'ECONNRESET'});
        }
        return result;
      }};
    },
  } as unknown as Pool);
  const s=scenario('pump');
  const engine=new Engine(store,{version:1,effectiveAt:epoch,value:s.value},
    {publishBar(){},publishSignal(signal){published.push(signal.id);},publishStatus(){}});
  try{
    engine.seed(instrument,history(),epoch);
    for(const input of s.events)await engine.observe({...input,receivedMono:performance.now()});
    await engine.maintenance(epoch+s.offset+5000,true);
    const signals=await store.feed(0,100);
    expect(lost).toBe(true);
    expect(signals).toHaveLength(1);
    expect(published).toEqual([signals[0].id]);
    const {rows}=await pool.query('SELECT value FROM pump_episodes');
    expect(rows.map(r=>r.value)).toMatchObject([{id:signals[0].id,peak:'150',reason:'pullback'}]);
    expect(await store.feedCursor()).toBe(1);
  }finally{await engine.drainWrites();engine.clearOutput();await pool.end();}
});

it.each(['40001','40P01','23514'])('bounds retries for SQLSTATE %s without burning a sequence',async code=>{
  const {pool}=await testDatabase('signal_retry');
  const store=new Store(pool);
  try{
    await pool.query(`CREATE SEQUENCE attempts;
      CREATE FUNCTION fail_first() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF nextval('attempts')=1 THEN RAISE EXCEPTION 'injected' USING ERRCODE='${code}'; END IF;
      RETURN NEW; END $$;
      CREATE TRIGGER fail_first BEFORE INSERT ON signals FOR EACH ROW EXECUTE FUNCTION fail_first()`);
    if(code==='23514'){
      await expect(store.commit(candidate,[],0)).rejects.toMatchObject({code});
      expect(await store.feedCursor()).toBe(0);
    }else{
      expect(await store.commit(candidate,[],0)).toMatchObject({seq:1,count24h:1});
      expect(await store.commit(candidate,[],0)).toBeNull();
      expect(await store.feed(0,10)).toHaveLength(1);
      expect(await store.feedCursor()).toBe(1);
    }
    expect(Number((await pool.query('SELECT last_value FROM attempts')).rows[0].last_value)).toBe(code==='23514'?1:2);
  }finally{await pool.end();}
});

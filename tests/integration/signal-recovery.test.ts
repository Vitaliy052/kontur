import {expect,it} from 'vitest';
import type {Pool} from 'pg';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {epoch,history,instrument,scenario} from '../../tools/replay/scaling-fixtures.ts';
import type {Candidate} from '../../packages/contracts/src/wire.ts';

const candidate:Candidate={instrumentId:instrument,marketAt:epoch,receivedAt:epoch+1,ruleId:'volume',
  episodeKey:'first',settingsVersion:1,evidence:{turnover:'400000'}};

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

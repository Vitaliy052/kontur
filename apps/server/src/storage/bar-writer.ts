import type {Pool} from 'pg';
import type {Bar} from '../../../../packages/contracts/src/market.ts';

const upsert=`ON CONFLICT(instrument_id,open_at) DO UPDATE SET value=excluded.value
  WHERE excluded.value->>'quality'='complete' OR bars.value->>'quality'='partial' OR
  (excluded.value->>'quality'='corrected' AND (excluded.value->>'revision')::integer>(bars.value->>'revision')::integer)`;
const single=`INSERT INTO bars(instrument_id,open_at,value)
  SELECT $1,(value->>'openAt')::bigint,value FROM jsonb_array_elements($2::jsonb) AS elements(value)
  ${upsert}`;
const multiple=`INSERT INTO bars(instrument_id,open_at,value)
  SELECT id,(value->>'openAt')::bigint,value FROM unnest($1::text[],$2::jsonb[]) AS entries(id,items)
  CROSS JOIN LATERAL jsonb_array_elements(items) AS elements(value)
  ${upsert}`;

type Write={id:string;payload:string;live:boolean;done:PromiseWithResolvers<void>};

// One FIFO per venue. Only combine simultaneous single-candle live writes.
// A repair or a second version of the same symbol starts a separate statement.
export class BarWriter{
  private readonly pool:Pool;
  private running=false;
  private queue:Write[][]=[];
  private tailIds=new Set<string>();
  constructor(pool:Pool){this.pool=pool;}
  save(id:string,bars:Bar[],live:boolean){
    const done=Promise.withResolvers<void>();
    const row={id,payload:JSON.stringify(bars),live,done};
    const combine=live&&bars.length===1;
    const tail=this.queue.at(-1);
    if(!tail||!combine||!this.tailIds.size||this.tailIds.size>=64||this.tailIds.has(id)){
      this.tailIds.clear();
      this.queue.push([row]);
    }else tail.push(row);
    if(combine)this.tailIds.add(id);
    if(!this.running){
      this.running=true;
      setImmediate(()=>void this.flush());
    }
    return done.promise;
  }
  private async flush(){
    while(this.queue.length){
      const rows=this.queue.shift()!;
      const write=()=>rows.length===1
        ?this.pool.query(single,[rows[0].id,rows[0].payload])
        :this.pool.query(multiple,[rows.map(r=>r.id),rows.map(r=>r.payload)]);
      try{
        await write();
        for(const row of rows)row.done.resolve();
      }catch(error){
        // Isolate invalid rows. A network outage should cost just one retry
        // per statement, never a new connection attempt per instrument.
        if(rows.length>1&&/^(22|23)/.test((error as {code?:string})?.code??'')){
          for(const row of rows){
            try{await this.pool.query(single,[row.id,row.payload]);row.done.resolve();}
            catch(failure){row.done.reject(failure);}
          }
        }else if(rows[0].live){
          try{await write();for(const row of rows)row.done.resolve();}
          catch(failure){for(const row of rows)row.done.reject(failure);}
        }else rows[0].done.reject(error);
      }
    }
    this.tailIds.clear();
    this.running=false;
  }
}

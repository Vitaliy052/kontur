import {Pool} from 'pg';

// The scanner lease occupies one general connection. Keep the existing
// ceiling of 12, including the connections reserved for live writes.
// pg opens connections lazily, so quiet markets pay no startup cost.
export function databasePools(connectionString:string){
  const create=(max:number)=>new Pool({connectionString,max,connectionTimeoutMillis:5000,query_timeout:12000});
  const general=create(7);
  const writers={binance:create(2),bybit:create(2),crossings:create(1)};
  const all=[general,...Object.values(writers)];
  return {general,writers,all,close:()=>Promise.all(all.map(pool=>pool.end()))};
}

export type WriterPools=ReturnType<typeof databasePools>['writers'];

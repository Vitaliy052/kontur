import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runReplay} from '../../apps/server/src/replay/run.ts';
export {runReplay};

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {Pool}=await import('pg');
  const {Store}=await import('../../apps/server/src/storage/store.ts');
  const {Engine}=await import('../../apps/server/src/market/engine.ts');
  if(!process.env.DATABASE_URL) throw Error('Укажи DATABASE_URL отдельной тестовой БД');
  if(process.env.KONTUR_MODE!=='replay') throw Error('Для команды требуется KONTUR_MODE=replay');
  const pool=new Pool({connectionString:process.env.DATABASE_URL});
  try {
    const store=new Store(pool);
    const client=await pool.connect();
    try {
      const {rows:[lock]}=await client.query('SELECT pg_try_advisory_lock(38482058) AS locked');
      if(!lock.locked) throw Error('Сканер уже работает с этой БД');
      const engine=new Engine(store,await store.currentSettings(),{
        publishBar:()=>{},publishStatus:()=>{},
        publishSignal:signal=>console.log(JSON.stringify({episodeKey:signal.episodeKey,marketAt:signal.marketAt,evidence:signal.evidence})),
      });
      try {await runReplay(engine,{startAt:Number(process.env.REPLAY_START_AT??'1795564800000'),speed:Number(process.argv[3]??'1'),path:process.argv[2]});}
      finally {engine.clearOutput();}
    } finally {client.release(true);}
  } finally {await pool.end();}
}

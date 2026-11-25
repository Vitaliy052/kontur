import {readdir,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {Pool} from 'pg';
import {profile} from '../../../../packages/contracts/src/settings.ts';

export async function migrate(pool:Pool) {
  const dir=new URL('../../../../db/migrations/',import.meta.url);
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(38482056)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY)');
    for(const file of (await readdir(dir)).filter(name=>/^\d+_.+\.sql$/.test(name)).sort()) {
      const {rowCount}=await client.query('SELECT 1 FROM schema_migrations WHERE name=$1',[file]);
      if(rowCount) continue;
      await client.query(await readFile(new URL(file,dir),'utf8'));
      await client.query('INSERT INTO schema_migrations(name) VALUES($1)',[file]);
    }
    await client.query('INSERT INTO settings_versions(version,effective_at,value) VALUES(1,0,$1) ON CONFLICT DO NOTHING',[profile]);
    await client.query('COMMIT');
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {client.release();}
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(!process.env.DATABASE_URL) throw Error('Укажи DATABASE_URL');
  const pool=new Pool({connectionString:process.env.DATABASE_URL});
  try {await migrate(pool); console.log('Миграции применены');}
  finally {await pool.end();}
}

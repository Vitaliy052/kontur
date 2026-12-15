import {readdir,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {Pool} from 'pg';
import {profile} from '../../../../packages/contracts/src/settings.ts';
import {listingExchanges} from '../listings/venues.ts';

export async function migrate(pool:Pool,grantApp=false) {
  const dir=new URL('../../../../db/migrations/',import.meta.url);
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(38482056)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY)');
    await client.query('ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text');
    const {rows}=await client.query<{name:string;checksum:string|null}>('SELECT name,checksum FROM schema_migrations');
    const applied=new Map(rows.map(row=>[row.name,row.checksum]));
    const files=(await readdir(dir)).filter(name=>/^\d+_.+\.sql$/.test(name)).sort();
    for(const {name,checksum} of rows) {
      if(files.includes(name)) continue;
      if(checksum!==null) throw Error(`Отсутствует применённая миграция ${name}`);
      console.warn(`Нет файла старой миграции ${name}, контрольная сумма неизвестна`);
    }
    for(const file of files) {
      const sql=(await readFile(new URL(file,dir),'utf8')).replace(/\r\n/g,'\n');
      const checksum=createHash('sha256').update(sql).digest('hex');
      const previous=applied.get(file);
      if(previous===undefined) {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',[file,checksum]);
      } else if(previous===null) {
        await client.query('UPDATE schema_migrations SET checksum=$2 WHERE name=$1',[file,checksum]);
      } else if(previous!==checksum) {
        throw Error(`Изменилась контрольная сумма миграции ${file}`);
      }
    }
    await client.query('INSERT INTO listing_venues(exchange) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING',[listingExchanges]);
    await client.query('INSERT INTO settings_versions(version,effective_at,value) VALUES(1,0,$1) ON CONFLICT DO NOTHING',[profile]);
    if(grantApp) await client.query(await readFile(new URL('../app-grants.sql',dir),'utf8'));
    await client.query('COMMIT');
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {client.release();}
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(!process.env.DATABASE_URL) throw Error('Укажи DATABASE_URL');
  const pool=new Pool({connectionString:process.env.DATABASE_URL});
  try {await migrate(pool,process.argv.includes('--grant-app')); console.log('Миграции применены');}
  finally {await pool.end();}
}

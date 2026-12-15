import {Pool} from 'pg';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export async function revokeSessions(pool:Pool) {
  // Notify the running scanner only after the deletion commits.
  const {rows:[result]}=await pool.query(`
    WITH revoked AS (DELETE FROM sessions RETURNING 1)
    SELECT count(*)::int AS count, pg_notify('kontur_sessions_revoked','') FROM revoked
  `);
  return result.count as number;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(!process.env.DATABASE_URL) throw Error('Укажи DATABASE_URL');
  const pool=new Pool({connectionString:process.env.DATABASE_URL});
  try {console.log('Отозвано сеансов:',await revokeSessions(pool));}
  catch {console.error('Не удалось отозвать сеансы. Проверьте подключение к БД.');process.exitCode=1;}
  finally {await pool.end();}
}

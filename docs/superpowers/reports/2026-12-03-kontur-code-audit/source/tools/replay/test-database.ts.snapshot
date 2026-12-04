import {Pool} from 'pg';
import {randomBytes} from 'node:crypto';
import {migrate} from '../../apps/server/src/storage/migrate.ts';

export async function testDatabase(label:string) {
  const url=process.env.TEST_DATABASE_URL;
  if(!url || !/^kontur_scaling_test(?:_|$)/.test(new URL(url).pathname.slice(1)))
    throw Error('TEST_DATABASE_URL must name a separate kontur_scaling_test_* database');
  if(url===process.env.DATABASE_URL) throw Error('Test and owner database must differ');
  const admin=new Pool({connectionString:url});
  const schema='stage1_'+label.replace(/[^a-z0-9]/g,'_')+'_'+randomBytes(6).toString('hex');
  try {await admin.query(`CREATE SCHEMA ${schema}`);} finally {await admin.end();}
  const pool=new Pool({connectionString:url,options:`-c search_path=${schema}`});
  try {await migrate(pool);} catch(error) {await pool.end();throw error;}
  // Retain results for inspection. No DROP/TRUNCATE, no access to owner tables.
  return {pool,schema};
}

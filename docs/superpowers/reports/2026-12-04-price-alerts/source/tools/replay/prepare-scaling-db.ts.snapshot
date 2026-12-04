import {Pool} from 'pg';
import {writeFile} from 'node:fs/promises';

// Uses only CREATE DATABASE against the local maintenance database.
// Never migrates, truncates or restores the owner's database.
if(!process.env.DATABASE_URL) throw Error('Load local .env with DATABASE_URL');
const url=new URL(process.env.DATABASE_URL);
if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)) throw Error('Only local PostgreSQL is allowed');
const database='kontur_scaling_test_'+Date.now();
url.pathname='/postgres';
const admin=new Pool({connectionString:url.href});
try {await admin.query(`CREATE DATABASE ${database}`);} finally {await admin.end();}
url.pathname='/'+database;
await writeFile('.env.scaling-test','TEST_DATABASE_URL='+url.href+'\n',{mode:0o600});
console.log(`Created ${database}; connection saved in ignored .env.scaling-test`);

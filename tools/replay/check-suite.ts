import {spawn} from 'node:child_process';
import {testDatabase} from './test-database.ts';

// Some legacy tests use fixed keys and timestamps. Give every complete run a fresh
// schema, retaining earlier evidence and never truncating a shared database.
const {pool,schema}=await testDatabase('suite');
await pool.end();
console.log(JSON.stringify({schema,isolated:true}));
const args=process.argv.slice(2);
const child=spawn(process.execPath,['node_modules/vitest/vitest.mjs','run',
  ...(args.length?args:['tests/unit','tests/contract','tests/integration'])],{
  env:{...process.env,PGOPTIONS:`-c search_path=${schema}`},stdio:'inherit'});
process.exitCode=await new Promise<number>((resolve,reject)=>{
  child.once('error',reject);child.once('exit',code=>resolve(code??1));
});

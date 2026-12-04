import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const origin='http://127.0.0.1:4178',hash=data=>createHash('sha256').update(data).digest('hex');
const page=await fetch(origin+'/'),html=await page.text(),health=await fetch(origin+'/health'),access=await fetch(origin+'/api/bootstrap');
const assets=[...html.matchAll(/(?:src|href)="(\/assets\/[^" ]+)"/g)].map(match=>match[1]);
const checks=[];
for(const path of assets){
 const response=await fetch(origin+path),bytes=Buffer.from(await response.arrayBuffer()),expected=await readFile('.pg/chart-history-repair-web'+path);
 checks.push({path,status:response.status,sha256:hash(bytes),matchesBuild:hash(bytes)===hash(expected),...(path.endsWith('.css')?{spacingB:bytes.toString().includes('--chart-gap:4px')}: {})});
}
const report={at:new Date().toISOString(),page:page.status,health:health.status,healthBody:await health.json(),unauthenticatedBootstrap:access.status,assets:checks};
await writeFile('output/chart-history-repair-2/local-smoke.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
if(page.status!==200||health.status!==200||access.status!==401||!checks.length||checks.some(a=>a.status!==200||!a.matchesBuild||a.spacingB===false))process.exitCode=1;

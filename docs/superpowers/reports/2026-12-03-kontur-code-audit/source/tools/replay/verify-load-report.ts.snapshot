import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const directory=process.argv[2]??'output/scaling-load';
const read=async(name:string)=>JSON.parse(await readFile(directory+'/'+name,'utf8'));
const report=await read('summary.json'),guard=await read('guard.json');
const apiSha=createHash('sha256').update(await readFile('apps/server/src/api/app.ts')).digest('hex');
assert.equal(guard.originalApiSha256,apiSha,'Production API differs from measured revision');
assert.equal(guard.attempts.filter((a:any)=>a.accepted).length,16);
assert.match(guard.attempts[16].error,/HTTP 503/);
assert.equal(report.reports.length,report.counts.length);
const facts=[];
for(const r of report.reports) {
  assert.deepEqual(r.failures,[],`Failure at ${r.count} clients`);
  assert.equal(r.originalApiSha256,apiSha);
  assert.equal(r.signals.expectedDeliveries,r.count*r.signals.committed);
  assert.equal(r.signals.receivedDeliveries,r.signals.expectedDeliveries);
  assert.equal(r.signals.rawCommitToSocketMs.length,r.signals.expectedDeliveries);
  const sorted=[...r.signals.rawCommitToSocketMs].sort((a:number,b:number)=>a-b);
  assert(sorted.every((x:number)=>Number.isFinite(x)&&x>=0));
  assert.equal(r.signals.commitToSocketMs.p95,sorted[Math.ceil(sorted.length*.95)-1]);
  assert.equal(r.market.completed,r.market.offered);
  assert.equal(r.history.successes,r.count*9);
  assert.deepEqual(r.signals.missing,[]);assert.equal(r.signals.duplicates,0);assert.equal(r.signals.unexpectedCloses,0);
  assert.deepEqual(r.history.failures,[]);assert.deepEqual(r.httpErrors,[]);assert.deepEqual(r.pageErrors,[]);
  facts.push({clients:r.count,deliveries:r.signals.receivedDeliveries,socketP95Ms:r.signals.commitToSocketMs.p95,
    cpuOneCorePercent:r.steadyStats.cpuOneCorePercent,nodePeakMiB:r.steadyStats.rssPeakBytes/1048576,
    offeredRate:r.targetMarketRate,actualRate:r.market.observedRate,marketLagP95Ms:r.market.scheduleLagMs.p95,
    historyWholeBurstP95Ms:r.history.nineChartsUpperMs.p95,browserP95Ms:r.browserCommitToVisibleUpperMs.p95});
}
console.table(facts);
console.log('PASS: input counts, delivery counts, errors and production API hash verified.');
console.log('Latency/throughput budgets are NOT acceptance gates in this verifier; inspect the table.');

// Planning arithmetic, not measured capacity. Official quotes checked 2026-12-03.
import {readFile,writeFile} from 'node:fs/promises';
const run=JSON.parse(await readFile('output/scaling-load/summary.json','utf8'));
const reference=run.reports.find((r:any)=>r.count===150);
if(!reference)throw Error('Run the 150-connection baseline first');
const assumptions={socketsPerOnlineAccount:1.5,hoursPerDay:8,days:30,transportAndOtherHttpFactor:1.3,
  referenceConnections:150,referencePayloadMbps:reference.approximateSteadyPayloadMbps,
  // Measured payload rate is extrapolated; TLS/HTTP allowance is a planning choice.
  selectelIncludedGB:3000,selectelExtraRubPerGB:0.8962,backupRubPerGB:3,minimumBackupGB:100,domainRubPerYear:450};
const traffic=(people:number,hours:number)=>{
  const sockets=people*assumptions.socketsPerOnlineAccount;
  const gb=reference.approximateSteadyPayloadMbps/150*sockets*hours*3600*30/8/1000*1.3;
  return {people,sockets,hoursPerDay:hours,estimatedGB:gb,estimatedSelectelExtraRub:Math.max(0,gb-3000)*.8962};
};
const firstVds=[
  {vcpu:2,ramGB:4,baseDiskGB:60,targetDiskGB:80,moscowRub:1449,netherlandsRub:1489,backupGB:100},
  {vcpu:4,ramGB:8,baseDiskGB:80,targetDiskGB:120,moscowRub:2369,netherlandsRub:2489,backupGB:100},
  {vcpu:8,ramGB:12,baseDiskGB:120,targetDiskGB:200,moscowRub:3739,netherlandsRub:3939,backupGB:200},
].map(c=>({...c,extraDiskRub:(c.targetDiskGB-c.baseDiskGB)*12,
  moscowTotalRub:c.moscowRub+(c.targetDiskGB-c.baseDiskGB)*12+c.backupGB*3+450/12,
  netherlandsTotalRub:c.netherlandsRub+(c.targetDiskGB-c.baseDiskGB)*12+c.backupGB*3+450/12}));
const selectel=[{vcpu:4,ramGB:8,diskGB:80,rub:1100,backupGB:100},
  {vcpu:6,ramGB:12,diskGB:120,rub:2000,backupGB:100},
  {vcpu:8,ramGB:16,diskGB:160,rub:3000,backupGB:200}].map(c=>({...c,totalBeforeExtraTrafficRub:c.rub+c.backupGB*3+450/12}));
const result={checkedAt:'2026-12-03',capacityCertified:false,assumptions,firstVds,selectel,
  largeUnverifiedCandidate:{vcpu:16,ramGB:32,diskGB:300,
    // Published new base plus announced resource multipliers applied to published old add-ons.
    formula:'1429 + 14*(290*1.20) + 15*(260*1.40) + 14*(260*1.35) + 500*3 + 450/12',
    moscowPlanningRub:1429+14*290*1.2+15*260*1.4+14*260*1.35+500*3+450/12,
    priceNeedsConfiguratorConfirmation:true,capacityCertified:false},
  traffic:[10,50,100,200,300,1000].flatMap(n=>[traffic(n,8),traffic(n,24)]),
  sources:{firstVdsNewPrices:'https://firstvds.ru/blog/izmenenie-cen-na-virtualnye-servery-i-uslugi-1-dekabrya-2026-i-1-yanvarya-2027-goda',
    firstVdsConfigurations:'https://firstvds.ru/docs/tariffs.html',
    selectel:'https://selectel.ru/services/cloud/vps-vds/',backup:'https://firstvds.ru/services/s3'}};
await writeFile('output/scaling-load/vps-costs.json',JSON.stringify(result,null,2)+'\n');
console.table(firstVds);console.table(selectel);console.table(result.traffic);

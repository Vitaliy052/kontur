import {readFile,readdir,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {build} from 'vite';
import {chromium} from '@playwright/test';
import {initial,broad,swing,type Snapshot} from '../../packages/contracts/src/formations.ts';
import {digest,type Archive} from './archive.ts';
import {alignPair,shortlist,snapshotView,type View} from './selection.ts';

const [dir,batch,selection]=process.argv.slice(2).filter(arg=>!arg.startsWith('--'));
if(!dir||!batch||!/^\w+$/.test(batch))throw Error('Usage: contact-sheet.ts <dataset> <batch> [indices]');
const sample=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));
const dest=join('output/formations',batch);
const root=join(dir,(process.argv.includes('--wide')?broad:process.argv.includes('--baseline')?initial:swing).version);
const files=(await readdir(root)).filter(f=>f.endsWith('.json')&&f!=='profile.json').sort();
const events:Snapshot[]=[];
const hashes=new Map<string,string>();
const pair=process.argv.find(arg=>arg.startsWith('--pair='))?.slice(7);
for(const file of files){
  const result=JSON.parse(await readFile(join(root,file),'utf8'));
  const symbol=file.split('-')[0];
  if(hashes.has(symbol))throw Error('Multiple versions in '+root+' for '+symbol);
  hashes.set(symbol,result.sha256);
  events.push(...result.events);
}
console.log('Approaches',events.filter(e=>e.stage==='approach').length,'formed',events.filter(e=>e.stage==='formed').length);
const pool:Snapshot[]=[];
const remaining=new Set(events);
for(let round=0;round<4;round++){
  const group=shortlist([...remaining],12);
  for(const s of group){
    pool.push(s);
    for(const item of remaining)if(item.instrument===s.instrument&&Math.abs(item.asOf-s.asOf)<6*3600000)remaining.delete(item);
  }
}
// Include multi-wave and wick tests even if cleaner three-point fits dominate the ranking.
for(const group of [events.filter(s=>s.contacts.length>=4),
  events.filter(s=>s.stage==='formed'&&s.contacts.some(c=>c.error< -0.1))]){
  pool.push(...shortlist(group.filter(s=>!pool.some(x=>x.id===s.id)),6));
}
let picks=selection?selection.split(',').map(i=>pool[Number(i)-1]):pool;
if(pair){
  if(!/^\w+\/\w+$/.test(pair))throw Error('Expected --pair=A/A03');
  const [folder,number]=pair.split('/');
  const old=JSON.parse(await readFile(join('output/formations',folder,'index.json'),'utf8'));
  const entry=old.records.find((r:{label:string})=>r.label===number);
  if(!entry)throw Error('Missing reference');
  const s:Snapshot=entry.snapshot;
  if(entry.archive!==hashes.get(s.instrument.split(':')[2]))throw Error('Different source data');
  const alt=events.filter(t=>t.id!==s.id&&t.instrument===s.instrument&&t.stage===s.stage&&
    t.line.side===s.line.side&&t.asOf===s.asOf).sort((a,b)=>(b.score??0)-(a.score??0))[0];
  if(!alt)throw Error('No alternate line at this cutoff');
  picks=[s,alt];
}
if(picks.some(s=>!s)||!picks.length||new Set(picks.map(s=>s.id)).size!==picks.length)throw Error('Invalid picks');
const views:View[]=[],records=[];
for(const [index,s] of picks.entries()){
  const label=batch[0].toUpperCase()+String(index+1).padStart(2,'0');
  const symbol=s.instrument.split(':')[2];
  const history:Archive=JSON.parse(await readFile(join(dir,symbol+'-'+sample.from+'-'+sample.until+'.json'),'utf8'));
  if(hashes.get(symbol)!==digest(history.bars))throw Error('Source changed');
  const view=snapshotView(s,history.bars,label);
  views.push(view);
  records.push({label,poolIndex:pool.indexOf(s)+1,archive:history.sha256,viewHash:digest(view),snapshot:s});
  console.log(label,symbol,s.age,s.score,s.line.side,s.distance.toFixed(3));
}
if(pair){
  const aligned=alignPair(views[0],views[1]);
  views.splice(0,2,...aligned);
  records.forEach((r,i)=>{r.viewHash=digest(views[i]);});
}
const manifest=JSON.stringify({dir,source:sample.source,profile:JSON.parse(await readFile(join(root,'profile.json'),'utf8')),pair,records},null,2);
await mkdir(dest,{recursive:true});
const indexPath=join(dest,'index.json');
const prior=await readFile(indexPath,'utf8').catch(err=>{if(err.code!=='ENOENT')throw err;});
if(prior&&prior!==manifest)throw Error('Batch already assigned. Use a new name.');
if(!prior)await writeFile(indexPath,manifest,{flag:'wx'});
const bundle=await build({configFile:false,logLevel:'error',build:{write:false,lib:{
  entry:'tools/formations/plot.ts',formats:['iife'],name:'KonturSheet'}}});
const output=Array.isArray(bundle)?bundle[0]:bundle;
if(!('output' in output))throw Error('Missing local bundle');
const script=output.output[0].code;
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL??'msedge',headless:true});
try{
  const context=await browser.newContext({offline:true,viewport:{width:1660,height:pair?527:1040}});
  for(let offset=0;offset<views.length;offset+=4){
    const page=await context.newPage();
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;padding:14px;background:#06090e;color:#edf4fc;font:16px 'Segoe UI';display:grid;grid-template-columns:1fr 1fr;gap:14px}
    article{border:1px solid #293541;background:#0c1118;border-radius:12px;overflow:hidden;padding:0 10px 6px}
    header{height:60px;display:flex;align-items:center;gap:15px;padding:0 6px}
    b{background:#20374c;color:#b6dcff;padding:4px 10px;border-radius:6px;font-size:19px}
    strong{font-size:20px}span{color:#a7bacd}time{margin-left:auto;color:#a7bacd;white-space:pre;font-variant-numeric:tabular-nums}
    main{position:relative;height:431px}main>canvas{position:absolute;inset:0;width:100%;height:100%;z-index:5}
    </style><body></body>`);
    await page.addScriptTag({content:script});
    await page.evaluate(async rows=>await (window as Window & typeof globalThis & {drawViews:(v:View[])=>Promise<void>}).drawViews(rows),
      views.slice(offset,offset+4));
    await page.screenshot({path:join(dest,'sheet-'+(offset/4+1)+'.png')});
    await page.close();
  }
}finally{await browser.close();}

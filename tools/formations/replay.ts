import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {archive,digest} from './archive.ts';
import {advanceDetector,newDetector} from '../../apps/server/src/market/formations/detector.ts';
import {initial,broad,swing,type Snapshot} from '../../packages/contracts/src/formations.ts';

const dir=process.argv[2],profile=process.argv.includes('--wide')?broad:process.argv.includes('--baseline')?initial:swing;
const manifest=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));
const dest=join(dir,profile.version);
await mkdir(dest,{recursive:true});
await writeFile(join(dest,'profile.json'),JSON.stringify(profile,null,2));
for(const file of manifest.files){
  if(file.gaps.length)continue;
  const {bars,sha256}=await archive(async()=>{throw Error('Missing local archive');},file.symbol,manifest.from,
    manifest.until,new AbortController().signal,dir);
  if(sha256!==file.sha256)throw Error('Changed archive');
  const state=newDetector('binance:usdt-perp:'+file.symbol,profile);
  const events:Snapshot[]=[];
  for(const bar of bars){
    const snapshots=advanceDetector(state,bar);
    if(bar.openAt>=manifest.start)events.push(...snapshots);
  }
  const result={sha256,profile,events,rejected:Object.fromEntries(state.rejected)};
  const id=digest(result).slice(0,12);
  await writeFile(join(dest,file.symbol+'-'+id+'.json'),JSON.stringify(result));
  console.log(file.symbol,id,events.length,events.filter(s=>s.stage==='formed').length);
}

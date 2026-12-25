import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Pivot,Snapshot} from '../../packages/contracts/src/formations.ts';
import {newSeries,advancePivots,type Row} from '../../apps/server/src/market/formations/pivots.ts';
import {assigned,type Rating} from './labels.ts';
import {digest,type Archive} from './archive.ts';
import {alignPair,snapshotView} from './selection.ts';

// Diagnostic only. Do not rank or discard formations until independent calibration.
export function anchorContext(rows:Row[],a:Pivot){
  if(a.i<15||!rows[a.i]?.atr)return null;
  const direction=a.side==='support'?1:-1;
  const atr=rows[a.i].atr;
  const distances=rows.slice(a.i-15,a.i).map(r=>direction*(r.close-a.price)/atr);
  const incomingATR=Math.max(0,...distances);
  return {incomingATR,review:incomingATR<2};
}

type RecordView={label:string;viewHash:string;snapshot:Snapshot;archive:string};
async function compare(batch:string){
  const read=async(path:string)=>JSON.parse(await readFile(path,'utf8'));
  const {dir,records,pair}:{dir:string;records:RecordView[];pair?:string}=await read(join(batch,'index.json'));
  const {from,until}=await read(join(dir,'sample.json'));
  const ratings:Rating[]=await read(join(batch,'labels.json')).catch(err=>{
    if(err.code==='ENOENT')return [];
    throw err;
  });
  const labels=assigned(records,ratings,'owner');
  for(const {label,snapshot:s,archive,viewHash} of records){
    const symbol=s.instrument.split(':')[2];
    const {bars}:Archive=await read(join(dir,symbol+'-'+from+'-'+until+'.json'));
    const view=snapshotView(s,bars,label);
    const other=pair?records.find(r=>r.label!==label):undefined;
    const rendered=other?alignPair(view,snapshotView(other.snapshot,bars,other.label))[0]:view;
    if(digest(bars)!==archive||digest(rendered)!==viewHash)throw Error('Changed input '+label);
    const series=newSeries();
    for(const bar of bars){
      if(bar.openAt>s.line.a.at)break;
      advancePivots(series,bar);
    }
    const a=series.rows.at(-1);
    if(!a||a.at!==s.line.a.at)throw Error('Missing anchor '+label);
    const context=anchorContext(series.rows,{...s.line.a,i:series.rows.length-1});
    console.log(label,symbol,context?.incomingATR.toFixed(2),context?.review?'review':'—',
      labels.find(l=>l.shot.label===label)?.rating.decision??'unrated');
  }
}
if(import.meta.main)await compare(process.argv[2]);

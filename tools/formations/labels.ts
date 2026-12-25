import type {Snapshot} from '../../packages/contracts/src/formations.ts';

export type Shot={label:string;viewHash:string;snapshot:Pick<Snapshot,'id'|'instrument'|'version'|'asOf'>&{line:{a:{at:number}}}};
export type Rating={label:string;viewHash:string;version:string;by:'owner'|'assistant';
  decision:'keep'|'review'|'reject'|'adjust';note?:string};

// Conservatively group overlapping windows of the same contract even if the line was refitted.
function overlap({snapshot:a}:Shot,{snapshot:b}:Shot){
  return a.instrument===b.instrument&&a.line.a.at<b.asOf&&b.line.a.at<a.asOf;
}
export function checkSplit(train:Shot[],holdout:Shot[]){
  for(const s of holdout)if(train.some(t=>overlap(s,t)))throw Error('Overlapping episode: '+s.label);
}
export function assigned(shots:Shot[],ratings:Rating[],by:Rating['by']){
  const out:{shot:Shot;rating:Rating}[]=[];
  for(const shot of shots){
    const rating=ratings.find(r=>r.by===by&&r.label===shot.label&&r.viewHash===shot.viewHash&&r.version===shot.snapshot.version);
    if(rating&&!out.some(x=>overlap(x.shot,shot)))out.push({shot,rating});
  }
  return out;
}

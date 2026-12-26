import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Line,Profile,Snapshot,Stage} from '../../../../../packages/contracts/src/formations.ts';
import {advancePivots,newSeries} from './pivots.ts';
import {buildCandidates,direction,priceAt,validateBoundary} from './geometry.ts';
import {collectContacts} from './contacts.ts';
import {quality} from './quality.ts';
import {strongAnchor} from './anchor.ts';

type Track={line:Line;firstSeen?:number;sent?:Stage;stageAt?:number;
  shape:NonNullable<ReturnType<typeof collectContacts>>;through:number;grade?:ReturnType<typeof quality>};
export function newDetector(instrument:string,profile:Profile){
  return {instrument,profile,series:newSeries(),tracks:[] as Track[],rejected:new Map<string,number>()};
}
type Detector=ReturnType<typeof newDetector>;

function similar(a:Line,b:Line,i:number,atr:number){
  const start=Math.max(a.a.i,b.a.i);
  if(a.side!==b.side||i-start<0.6*(i-Math.min(a.a.i,b.a.i)))return false;
  return Math.max(Math.abs(priceAt(a,start)-priceAt(b,start)),Math.abs(priceAt(a,i)-priceAt(b,i)))<0.5*atr;
}

// Emit only the first eligible snapshot of each stage. Never refit a published line.
export function advanceDetector(state:Detector,bar:Bar):Snapshot[]{
  const {instrument,series,profile:p,rejected}=state;
  const reject=(why:string)=>rejected.set(why,(rejected.get(why)??0)+1);
  const found=advancePivots(series,bar);
  const rows=series.rows,i=rows.length-1,r=rows[i];
  if(i===0)state.tracks=[];
  for(const b of found)for(const line of buildCandidates(series.pivots,b,p)){
    if(Math.abs(line.a.price-b.price)<1.5*r.atr){reject('shallow');continue;}
    const shape=collectContacts(rows,line,p);
    if(!shape){reject('base');continue;}
    state.tracks.push({line,shape,through:i});
  }
  const shown:{track:Track;snapshot:Snapshot;rank:number}[]=[];
  const liquid=(!p.minTurnoverDay||rows.length>=1440&&series.turnoverDay>=p.minTurnoverDay)
    &&series.turnover15>=p.minTurnover15;
  state.tracks=state.tracks.filter(track=>{
    const {line}=track,{a,b}=line,age=i-a.i;
    if(age>p.maxAge){reject('age');return false;}
    // Both 15-minute legs are known by this point. A wider context can only disqualify a line.
    if(p.anchor&&age>=15&&!strongAnchor(rows,a,age,p.anchor)){reject('weakAnchor');return false;}
    if(!validateBoundary(line,r,i,p)){reject('boundary');return false;}
    const price=priceAt(line,i),distance=100*Math.abs(r.close-price)/r.close;
    // Closed bars determine contacts and quality. Reuse them across live ticks
    // and browser filters, invalidating both on the next closed minute.
    const structure=track.through===i?track.shape:collectContacts(rows,line,p);
    if(!structure){reject('structure');return false;}
    track.through=i;track.shape=structure;track.grade=undefined;
    const last=structure.contacts.at(-1)!;
    if(i-last.i>last.i-a.i){reject('extension');return false;}
    if(track.sent==='formed'||age<p.minAge||!liquid||distance>p.maxPercent)return true;
    const stage=structure.contacts.length>=3?'formed':'approach';
    if(stage===track.sent)return true;
    if(stage==='approach'){
      const prev=direction(line)*(rows[i-1].close-priceAt(line,i-1));
      const d=Math.abs(r.close-price);
      if(!structure.ready||(!structure.pending&&(d>=prev||d>1.5*r.atr)))return true;
    }
    const {points,score,compression}=track.grade=quality(line,structure,i,r.atr,p);
    if(stage==='formed'&&score<p.minScore)return true;
    const asOf=bar.openAt+60000;
    const id=[instrument,line.side,a.at,b.at].join('/');
    const snapshot:Snapshot={id,instrument,line,age,asOf,stage,firstSeen:track.firstSeen??asOf,
      contacts:structure.contacts,waves:structure.waves,distance,compression,version:p.version,
      score:stage==='formed'?score:null,points:stage==='formed'?points:{}};
    shown.push({track,snapshot,rank:score});
    return true;
  });
  const result:Snapshot[]=[];
  for(const {track,snapshot} of shown.sort((a,b)=>b.rank-a.rank)){
    if(state.tracks.some(t=>t!==track&&t.sent===snapshot.stage&&similar(t.line,track.line,i,r.atr))){
      reject('duplicate');continue;
    }
    track.sent=snapshot.stage;
    track.stageAt=snapshot.asOf;
    track.firstSeen=snapshot.firstSeen;
    result.push(snapshot);
  }
  return result;
}

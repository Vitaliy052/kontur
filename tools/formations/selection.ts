import type {Bar} from '../../packages/contracts/src/market.ts';
import {contextMinutes,type Snapshot} from '../../packages/contracts/src/formations.ts';

export function snapshotView(s:Snapshot,history:Bar[],label:string){
  const first=s.line.a.at,from=first-60000*contextMinutes(s.age);
  const bars=history.filter(b=>b.openAt>=from&&b.openAt<s.asOf);
  const last=bars.at(-1)?.openAt;
  if(last!==s.asOf-60000||s.line.a.knownAt>s.asOf||s.line.b.knownAt>s.asOf||
     bars[0].openAt>first||bars.some((b,i)=>!b.final||b.quality==='partial'||b.openAt!==bars[0].openAt+i*60000))
    throw Error('Incomplete or premature snapshot '+label);
  const markers=s.contacts.map(c=>{
    if(c.at>last||c.confirmed<c.i||c.at+(c.confirmed-c.i)*60000>last)throw Error('Future contact');
    return {time:c.at,price:c.price};
  });
  return {label,symbol:s.instrument.split(':')[2],bars,markers,asOf:s.asOf,stage:s.stage,
    first,price:s.line.a.price,slope:s.line.slope};
}
export type View=ReturnType<typeof snapshotView>;

export function alignPair(left:View,right:View):View[]{
  if(left.symbol!==right.symbol||left.asOf!==right.asOf)throw Error('Different time or contract');
  const bars=left.bars.length>=right.bars.length?left.bars:right.bars;
  return [{...left,bars},{...right,bars}];
}

// Select varied examples for discussion only. These are not performance samples.
function priority(s:Snapshot){
  const span=s.line.b.i-s.line.a.i,ratio=(s.age-span)/span;
  const balance=Math.min(1,ratio/0.75);
  const waves=Math.min(...s.waves);
  const amplitude=Math.min(1,Math.abs(s.line.slope)*s.age/s.line.a.price*100);
  if(s.stage==='formed')return (s.score??0)+6*balance+3*amplitude+Math.min(5,waves);
  return 12*balance+Math.min(10,waves)+6*amplitude+Math.min(4,s.line.b.reaction);
}
export function shortlist(events:Snapshot[],count:number){
  const used=new Set<string>(),out:Snapshot[]=[];
  const ranked=events.map(s=>({s,rank:priority(s)})).sort((a,b)=>b.rank-a.rank||a.s.id.localeCompare(b.s.id)||a.s.asOf-b.s.asOf);
  for(let k=0;k<count;k++){
    const stage=k%12<8?'formed':'approach',side=k%2?'resistance':'support';
    const min=[50,85,15,125,45,95][Math.floor(k%12/2)];
    const max=[110,180,42,360,100,360][Math.floor(k%12/2)];
    const eligible=({s}:{s:Snapshot})=>!used.has(s.instrument);
    const match=ranked.find(x=>eligible(x)&&x.s.stage===stage&&x.s.line.side===side&&x.s.age>=min&&x.s.age<=max)
      ??ranked.find(x=>eligible(x)&&x.s.stage===stage)??ranked.find(eligible);
    if(!match)break;
    used.add(match.s.instrument);
    out.push(match.s);
  }
  return out;
}

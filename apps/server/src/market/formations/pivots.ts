import type {Bar} from '../../../../../packages/contracts/src/market.ts';
import type {Pivot,Side} from '../../../../../packages/contracts/src/formations.ts';

export type Row={at:number;low:number;high:number;bottom:number;top:number;close:number;atr:number;turnover:number};
export function newSeries(){
  return {rows:[] as Row[],pivots:[] as Pivot[],atr:0,history:[] as number[],turnoverDay:0,turnover15:0};
}
export type Series=ReturnType<typeof newSeries>;

export function advancePivots(s:Series,bar:Bar):Pivot[]{
  if(!bar.final||bar.quality==='partial')throw Error('Closed minutes required');
  const prev=s.rows.at(-1);
  if(prev&&bar.openAt!==prev.at+60000)Object.assign(s,newSeries());
  const {rows,history}=s,n=rows.length;
  const low=+bar.low,high=+bar.high,open=+bar.open,close=+bar.close,turnover=+bar.turnover;
  const prior=n?rows[n-1].close:close;
  const tr=Math.max(high,prior)-Math.min(low,prior);
  // Exclude the current bar from the scale, even if it is an extreme wick.
  const atr=history.length===15?[...history].sort((a,b)=>a-b)[7]:0;
  s.atr=n<14?(s.atr*n+tr)/(n+1):(13*s.atr+tr)/14;
  if(n>=13)history.push(s.atr);
  if(history.length>15)history.shift();
  s.turnoverDay+=turnover-(rows[n-1440]?.turnover??0);
  s.turnover15+=turnover-(rows[n-15]?.turnover??0);
  rows.push({at:bar.openAt,low,high,bottom:Math.min(open,close),top:Math.max(open,close),close,atr,turnover});
  const found:Pivot[]=[];
  for(const w of [2,4,8,15]){
    const i=n-w,r=rows[i];
    if(i<w||!r.atr)continue;
    for(const side of ['support','resistance'] as Side[]){
      const sign=side==='support'?1:-1;
      const key=side==='support'?'low':'high';
      const price=r[key];
      let extreme=true,reaction=0;
      for(let j=i-w;j<=n;j++){
        const d=sign*(rows[j][key]-price);
        if(d<0||(d===0&&j<i)){extreme=false;break;}
        if(j>i)reaction=Math.max(reaction,sign*(rows[j].close-price)/r.atr);
      }
      if(!extreme||reaction<0.75||s.pivots.some(p=>p.i===i&&p.side===side))continue;
      found.push({side,i,price,confirmed:n,at:r.at,knownAt:bar.openAt+60000,reaction});
    }
  }
  s.pivots=s.pivots.filter(p=>n-p.i<=360).concat(found);
  return found;
}

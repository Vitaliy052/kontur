import type {Bar} from '../../../../../packages/contracts/src/market.ts';

// A single turnover spike is not enough. Evaluate the instrument before selecting any pattern.
export function liquidMinutes(history:readonly Bar[]){
  const start=history.length-30;
  if(start<0)return false;
  let still=0,streak=0,gaps=0,bodies=0,moving=0,active=0;
  const closes=new Set<number>();
  for(let i=start;i<history.length;i++){
    const b=history[i],high=+b.high,low=+b.low,close=+b.close;
    if(!b.final||b.quality!=='complete'||close<=0)return false;
    if(i>start){
      const prev=history[i-1];
      if(b.openAt-prev.openAt!==60000)return false;
      if(low>+prev.high||high<+prev.low)gaps++;
    }
    if(high===low||+b.turnover<=0){
      still++;streak++;
      if(streak>=3)return false;
    }else streak=0;
    if(+b.open!==close)bodies++;
    if((high-low)/close>=0.0004)moving++;
    if(i>=history.length-15&&+b.turnover>=1000)active++;
    closes.add(close);
  }
  return still<=3&&gaps<=3&&bodies>=18&&closes.size>=8&&moving>=15&&active>=8;
}

// Input is sorted and aligned. For each page split at the widest covered
// interval, so even hundreds of single-slot holes cost at most two ranges.
export function missingRanges(missing:number[],step:number){
  const ranges:{start:number;end:number}[]=[];
  for(let last=missing.length-1;last>=0;){
    let first=last,split=last,gap=step;
    while(first>0&&missing[last]-missing[first-1]<500*step){
      const distance=missing[first]-missing[first-1];
      if(distance>gap){gap=distance;split=first;}
      first--;
    }
    if(gap>step){
      ranges.push({start:missing[split],end:missing[last]+step});
      last=split-1;
    }
    ranges.push({start:missing[first],end:missing[last]+step});
    last=first-1;
  }
  return ranges;
}

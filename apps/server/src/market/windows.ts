export class Timeline<T extends {time:number}> {
  private points:T[]=[];
  private start=0;

  push(point:T) {
    const last=this.points.at(-1);
    if(last && point.time<last.time) return false;
    if(last?.time===point.time) this.points[this.points.length-1]=point;
    else this.points.push(point);
    return true;
  }
  first() {return this.points[this.start];}
  merge(past:T[]) {
    this.points=[...new Map([...past,...this.points.slice(this.start)].map(p=>[p.time,p])).values()].sort((a,b)=>a.time-b.time);
    this.start=0;
  }
  last() {return this.points.at(-1);}
  floor(time:number) {
    const index=this.upper(time)-1;
    return index>=this.start ? this.points[index] : undefined;
  }
  between(from:number,to:number) {
    return this.points.slice(this.upper(from-1),this.upper(to));
  }
  trim(before:number) {
    this.start=Math.max(this.start,this.upper(before-1)-1);
    if(this.start>1024 && this.start*2>=this.points.length) {
      this.points=this.points.slice(this.start);
      this.start=0;
    }
  }
  private upper(time:number) {
    let left=this.start;
    let right=this.points.length;
    while(left<right) {
      const middle=(left+right)>>>1;
      if(this.points[middle].time<=time) left=middle+1;
      else right=middle;
    }
    return left;
  }
}

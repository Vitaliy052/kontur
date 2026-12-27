import type {DensityCandidate} from '../../../../../packages/contracts/src/density.ts';
import type {Flow} from './book.ts';

// Only instantiated during a local sample. Follow the leading price of each
// confirmed zone. A zero size does not tell us who removed or filled the order.
export type Observation={id:string;near?:number;touch?:number;zero?:number};
type Tracked=Observation&{price:number;side:'bid'|'ask';from:number;last:number;until?:number};
export class BookObservations{
  private rows=new Map<string,Tracked>();
  depth(at:number,mid:number,approach:number,books:{bid:Map<number,number>;ask:Map<number,number>}){
    for(const row of this.rows.values()){
      if(row.until!==undefined)continue;
      if(!books[row.side].has(row.price)){row.zero=row.until=at;continue;}
      if(Math.abs(row.price/mid-1)*100<=approach)row.near??=at;
    }
  }
  trades(fills:Flow['fills']){
    if(!this.rows.size||!fills.length)return;
    const pending=new Map<number,Tracked[]>();
    for(const row of this.rows.values()){
      const key=row.side==='bid'?row.price:-row.price;
      const matches=pending.get(key);
      if(matches)matches.push(row);
      else pending.set(key,[row]);
    }
    for(const [price,,maker,at] of fills){
      const matches=pending.get(maker?price:-price);
      if(at===undefined||!matches)continue;
      for(const row of matches){
        if(at>=row.from&&at<=(row.until??Infinity))row.touch=Math.min(row.touch??at,at);
      }
    }
  }
  record(now:number,at:number,levels:DensityCandidate[],approach:number,out:Observation[]){
    for(const {id,price,side,distance} of levels){
      let row=this.rows.get(id);
      if(!row){
        row={id,price,side,from:at,last:now};
        this.rows.set(id,row);
      }
      row.last=now;
      if(row.zero===undefined)row.until=undefined;
      if(distance<=approach)row.near??=at;
    }
    for(const [id,row] of this.rows){
      // Allow late batches of trades to qualify a disappearance.
      if(now-row.last>4000){this.rows.delete(id);continue;}
      if(row.last!==now)row.until??=at;
      const {near,touch,zero}=row;
      if(near!==undefined||touch!==undefined||zero!==undefined)out.push({id,near,touch,zero});
    }
  }
}

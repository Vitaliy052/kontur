import {rankBook,similar} from './ranking.ts';
import {densityMinimum} from '../../../../../packages/contracts/src/density.ts';
import type {DensityCandidate,DensityConfig,DensityLevel,DensityReach,DepthHealth,HiddenDensity} from '../../../../../packages/contracts/src/density.ts';

type Rows=[string,string][];
export type Snapshot={lastUpdateId:number;bids:Rows;asks:Rows};
export type Diff={U:number;u:number;pu:number;b:Rows;a:Rows;s:string;E:number};
export type Flow={bid:number;ask:number;fills:[number,number,boolean][]};
export type Target={symbol:string;tick:number;flow:Flow;reach?:DensityReach};
export type BookReport={health?:DepthHealth;ready:string[];shallow:string[];levels:DensityLevel[];hidden:HiddenDensity[];asOf:number};
export type Command={kind:'targets';config:DensityConfig;targets:Target[]}|{kind:'snapshot';symbol:string;token:number;data?:Snapshot};
export type Report={kind:'report';data:BookReport}|{kind:'read'|'cancel';symbol:string;token:number};
type Side='bid'|'ask';
type Placement={mid:number;moves:number[]};
type Removed=Placement&{at:number;price:number;amount:number};
type Track=Placement&{nearSince?:number;level:DensityCandidate;high:number;low:number;traded:number;armed:boolean;lastFill:number;recoveredAt:number};
type Pull={at:number;price:number;confirmedAt:number};
const sides=['bid','ask'] as const;
export function median(values:number[]){
  values.sort((a,b)=>a-b);
  const mid=values.length>>1;
  return values.length%2?values[mid]:(values[mid-1]+values[mid])/2;
}
export function threshold(c:DensityConfig,flow:number,typical:number){
  return Math.max(densityMinimum,c.mode==='auto'?Math.max(c.floor,flow*c.flowSec/60):c.fixed,typical*c.multiple);
}

function apply(book:Map<number,number>,rows:Rows){
  for(const [p,q] of rows){
    const price=Number(p),qty=Number(q);
    if(!(price>0&&qty>=0&&Number.isFinite(price*qty)))throw Error('Invalid depth');
    if(qty===0)book.delete(price);
    else book.set(price,price*qty);
  }
}

// Only trust the contiguous range covered by the original snapshot. Binance
// sends absolute sizes, including updates beyond that range.
export class OrderBook{
  private seq=0;
  private maps={bid:new Map<number,number>(),ask:new Map<number,number>()};
  private end={bid:0,ask:0};
  private tracks={bid:new Map<number,Track>(),ask:new Map<number,Track>()};
  private pulls={bid:[] as Pull[],ask:[] as Pull[]};
  private removed={bid:[] as Removed[],ask:[] as Removed[]};
  // Keyed by the lifetime of a tracked price, never shared across snapshots.
  private lastMirror=new Map<string,number>();
  private target:Target;
  private config:DensityConfig;
  synced=false;
  shallow=false;
  constructor(snapshot:Snapshot,target:Target,config:DensityConfig){
    this.target=target;this.config=config;
    if(!Number.isSafeInteger(snapshot.lastUpdateId)||!snapshot.bids.length||!snapshot.asks.length)throw Error('Empty snapshot');
    this.seq=snapshot.lastUpdateId;
    apply(this.maps.bid,snapshot.bids);apply(this.maps.ask,snapshot.asks);
    this.end={bid:+snapshot.bids.at(-1)![0],ask:+snapshot.asks.at(-1)![0]};
  }
  update(target:Target,config:DensityConfig,now:number){
    if(!config.makerFilter||!config.mirror||!config.mirrorMemorySec||
        this.config.mirrorTolerance!==config.mirrorTolerance||this.config.sizeTolerance!==config.sizeTolerance||
        this.config.mergeTicks!==config.mergeTicks)this.lastMirror.clear();
    if(this.config.holdDistance!==config.holdDistance){
      for(const side of sides)for(const t of this.tracks[side].values()){
        t.nearSince=undefined;t.level.heldSec=0;
      }
    }
    if(this.config.moveWindowSec!==config.moveWindowSec||this.config.moveTolerance!==config.moveTolerance||
        this.config.replaceSec!==config.replaceSec||this.config.sizeTolerance!==config.sizeTolerance){
      for(const side of sides){
        this.removed[side]=[];
        for(const t of this.tracks[side].values()){t.moves=[];t.level.moves=0;}
      }
    }
    this.target=target;this.config=config;
    for(const [p,amount,buyerMaker] of target.flow.fills){
      const t=this.tracks[buyerMaker?'bid':'ask'].get(p);
      if(t){t.traded+=amount;t.lastFill=now;}
      // A trade can arrive on the market stream shortly after a book deletion.
      const removed=this.removed[buyerMaker?'bid':'ask'];
      for(let i=removed.length-1;i>=0&&removed[i].at>=now-2000;i--)if(removed[i].price===p)removed.splice(i,1);
      const pulls=this.pulls[buyerMaker?'bid':'ask'];
      for(let i=pulls.length-1;i>=0&&pulls[i].at>=now-2000;i--)if(pulls[i].price===p)pulls.splice(i,1);
    }
  }
  push(d:Diff,now:number){
    if(!Number.isSafeInteger(d.u)||!Number.isSafeInteger(d.U)||d.U>d.u)throw Error('Invalid sequence');
    if(!this.synced&&d.u<this.seq)return;
    if(this.synced?d.pu!==this.seq:d.U>this.seq)throw Error('Depth gap');
    this.seq=d.u;
    apply(this.maps.bid,d.b);apply(this.maps.ask,d.a);
    const bid=this.ordered('bid'),ask=this.ordered('ask');
    if(!bid.length||!ask.length||bid[0]>=ask[0])throw Error('Invalid spread');
    this.synced=true;
    this.shallow=false;
    const mid=(bid[0]+ask[0])/2;
    this.scan('bid',bid,mid,now);
    this.scan('ask',ask,mid,now);
  }
  private ordered(side:Side){
    const book=this.maps[side],sign=side==='bid'?-1:1;
    // Most books have no wall at all. In that case the best and last prices suffice
    // for spread validation, shallow coverage and removal of previous candidates.
    let first=Infinity,last=-Infinity,hasWall=false;
    const min=threshold(this.config,this.target.flow[side],0);
    for(const [p,size] of book){
      if((p-this.end[side])*sign>0){book.delete(p);continue;}
      first=Math.min(first,p*sign);last=Math.max(last,p*sign);
      if(size>=min)hasWall=true;
    }
    if(book.size<Math.min(25,this.config.neighbors)||book.size>4000)throw Error('Snapshot expired');
    return hasWall?[...book.keys()].sort((a,b)=>(a-b)*sign):[first*sign,last*sign];
  }
  private scan(side:Side,prices:number[],mid:number,now:number){
    const c=this.config,flow=this.target.flow[side],min=threshold(c,flow,0);
    const levels=this.maps[side],tracks=this.tracks[side],pulls=this.pulls[side];
    const distance=(p:number)=>Math.abs(p/mid-1)*100;
    if(distance(prices.at(-1)!)<c.distance)this.shallow=true;
    while(pulls.length&&pulls[0].at<now-c.penaltyMin*60000)pulls.shift();
    const seen=new Set<number>(),added:Track[]=[];
    for(let i=0;i<prices.length;i++){
      const price=prices[i],amount=levels.get(price)!;
      if(distance(price)>c.distance)break;
      if(amount<min)continue;
      const neighbors:number[]=[];
      for(let j=Math.max(0,i-c.neighbors);j<=Math.min(prices.length-1,i+c.neighbors);j++){
        if(j!==i)neighbors.push(levels.get(prices[j])!);
      }
      if(neighbors.length<c.neighbors)continue;
      const typical=median(neighbors),limit=threshold(c,flow,typical);
      if(amount<limit)continue;
      seen.add(price);
      const old=tracks.get(price),instrument='binance:usdt-perp:'+this.target.symbol;
      const since=old?.level.since??now;
      const demoted=c.penaltyMin>0&&pulls.filter(p=>p.confirmedAt<=now&&Math.abs(p.price/price-1)*100<=c.pullPct).length>=c.pulls;
      const level:DensityCandidate={heldSec:old?.level.heldSec??0,moves:old?.moves.length??0,id:instrument+'/'+side+'/'+price+'/'+since,instrument,side,price,amount,since,
        distance:distance(price),ratio:amount/typical,threshold:limit,flow,refills:old?.level.refills??0,demoted,count:1};
      const track:Track=old??{level,mid,moves:[],high:amount,low:amount,traded:0,armed:false,lastFill:0,recoveredAt:0};
      track.level=level;
      if(!old)added.push(track);
      if(level.distance<=c.holdDistance){
        track.nearSince??=now;
        level.heldSec=Math.max(level.heldSec,(now-track.nearSince)/1000);
      }else track.nearSince=undefined;
      if(amount>track.high&&!track.armed){track.high=amount;track.low=amount;track.traded=0;}
      track.low=Math.min(track.low,amount);
      if(track.high-track.low>=track.high*c.refillPct/100)track.armed=true;
      if(track.armed&&amount>=track.low+(track.high-track.low)*.8){
        // Wait for the next trade batch before ruling out a refill.
        if(!track.recoveredAt)track.recoveredAt=now;
        const traded=track.traded>=(track.high-track.low)*.5&&track.lastFill>=track.recoveredAt-5000;
        if(traded||now-track.recoveredAt>2000){
          if(traded)level.refills++;
          track.high=track.low=amount;track.traded=0;track.armed=false;track.recoveredAt=0;
        }
      }else track.recoveredAt=0;
      tracks.set(price,track);
    }
    const removed=this.removed[side];
    while(removed.length&&removed[0].at<now-c.replaceSec*1000)removed.shift();
    for(const [price,t] of tracks)if(!seen.has(price)){
      // Match a removed wall to just one new price. A changed threshold alone is not a removal.
      const residual=levels.get(price)??0;
      if((!t.lastFill||now-t.lastFill>2000)&&residual<=t.level.amount*c.sizeTolerance/100&&residual<t.level.amount){
        removed.push({at:now,price,amount:t.level.amount,mid:t.mid,moves:t.moves});
        if(removed.length>200)removed.shift();
      }
      if(!levels.has(price)&&distance(price)<=c.pullPct&&now-t.level.since>=c.ageSec*1000&&now-t.lastFill>2000){
        pulls.push({price,at:now,confirmedAt:now+2000});
        if(pulls.length>200)pulls.shift();
      }
      this.lastMirror.delete(t.level.id);
      tracks.delete(price);
    }
    for(const t of added){
      for(let j=removed.length-1;j>=0;j--){
        const old=removed[j],shift=t.level.price-old.price,drift=mid-old.mid;
        if(shift*drift<=0||!similar(Math.abs(shift),Math.abs(drift),c.moveTolerance)||
          !similar(t.level.amount,old.amount,c.sizeTolerance))continue;
        // Count relocations within a rolling window at placement, even before age confirmation.
        t.moves=[...old.moves.filter(at=>now-at<=c.moveWindowSec*1000),now].slice(-20);
        t.level.moves=t.moves.length;
        removed.splice(j,1);
        break;
      }
    }
  }
  ranked(now:number){
    return rankBook(this.report(now),this.config,now,this.target.reach,this.lastMirror);
  }
  report(now:number){
    const result:DensityCandidate[]=[];
    for(const side of sides){
      const confirmed=[...this.tracks[side].values()].map(t=>t.level)
        .filter(l=>now-l.since>=this.config.ageSec*1000).sort((a,b)=>a.distance-b.distance);
      let zone:DensityCandidate|undefined;
      for(const row of confirmed){
        if(zone&&Math.abs(row.price-zone.price)<=this.target.tick*(this.config.mergeTicks+.00001)){
          zone.amount+=row.amount;zone.count++;
          zone.since=Math.max(zone.since,row.since);
          zone.refills+=row.refills;
          zone.moves=Math.max(zone.moves,row.moves);
          zone.demoted||=row.demoted;
        }else{
          zone={...row};result.push(zone);
        }
      }
    }
    return result;
  }
}

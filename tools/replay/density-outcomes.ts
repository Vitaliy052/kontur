import type {Sample} from './market-report.ts';

type Episode={
  id:string;symbol:string;group:'visible'|'excluded'|'other';first:number;last:number;
  near?:number;touch?:number;zero?:number;gap:boolean;end:'open'|'unlisted'|'gap'|'zero';
};

// Only compare groups at first observation. A level can subsequently move
// between the visible and filtered lists without starting a second episode.
export function densityOutcomes(){
  const episodes=new Map<string,Episode>();
  const active=new Set<Episode>();
  let approach:number|undefined,lastReport:number|undefined,version:number|undefined,evidence=false;
  function add(sample:Sample){
    if(sample.config)approach=sample.config.approach;
    const feed=sample.feed;
    if(feed&&feed.asOf===lastReport&&sample.version===version)return;
    const interrupted=!feed||feed.state==='reconnecting'||feed.state==='off'||feed.state==='local'||
      sample.now-feed.asOf>=4000||version!==sample.version||
      (lastReport!==undefined&&(feed.asOf-lastReport>2500||feed.asOf<lastReport));
    version=sample.version;
    lastReport=feed?.asOf;
    const ready=new Set(feed?.ready);
    const control=new Set(sample.withoutMaker);
    const seen=new Set<string>();
    if(feed&&sample.now-feed.asOf<4000){
      for(const row of [...feed.levels,...feed.hidden]){
        const symbol=row.instrument.split(':')[2];
        if(!ready.has(symbol))continue;
        const {id}=row;
        seen.add(id);
        let item=episodes.get(id);
        if(!item){
          const group=!('reason' in row)?'visible':control.has(id)?'excluded':'other';
          item={id,symbol,group,first:feed.asOf,last:feed.asOf,gap:false,end:'open'};
          episodes.set(id,item);
        }else if(interrupted||item.end!=='open')item.gap=true;
        item.last=feed.asOf;
        item.end='open';
        if(sample.observations===undefined&&approach!==undefined&&row.distance<=approach)item.near??=feed.asOf;
        active.add(item);
      }
    }
    for(const item of active){
      if(seen.has(item.id))continue;
      item.gap||=interrupted||!ready.has(item.symbol);
      item.end=item.gap?'gap':'unlisted';
      active.delete(item);
    }
    if(!feed||sample.observations===undefined)return;
    evidence=true;
    for(const row of sample.observations){
      const item=episodes.get(row.id);
      if(!item||!ready.has(item.symbol))continue;
      if(row.near!==undefined)item.near=Math.min(item.near??Infinity,row.near);
      if(row.touch!==undefined)item.touch=Math.min(item.touch??Infinity,row.touch);
      if(row.zero!==undefined){
        item.zero=row.zero;
        item.end='zero';
        active.delete(item);
      }
    }
  }
  function result(){
    const details=[...episodes.values()];
    const groups=['visible','excluded','other'] as const;
    return {details,summary:Object.fromEntries(groups.map(group=>{
      const rows=details.filter(row=>row.group===group);
      const count=(test:(row:Episode)=>boolean)=>rows.filter(test).length;
      return [group,{episodes:rows.length,approached:approach===undefined?null:count(row=>row.near!==undefined),
        tradedAtPrice:evidence?count(row=>row.touch!==undefined):null,
        sizeWentToZero:evidence?count(row=>row.zero!==undefined):null,
        withGaps:count(row=>row.gap),unlisted:count(row=>row.end==='unlisted'),stillObserved:count(row=>row.end==='open')}];
    }))};
  }
  return {add,result};
}

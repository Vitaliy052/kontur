const definitions=[
  ['Сидней','Australia/Sydney',7,16],
  ['Азия','Asia/Tokyo',9,18],
  ['Европа','Europe/London',8,17],
  ['США','America/New_York',8,17],
  ['NYSE','America/New_York',9.5,16],
] as const;
// Regular equity sessions only. https://www.nyse.com/trade/hours-calendars
const holidays=new Set([
  '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25',
  '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24',
  '2028-01-17','2028-02-21','2028-04-14','2028-05-29','2028-06-19','2028-07-04','2028-09-04','2028-11-23','2028-12-25',
]);
const shortDays=new Set(['2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24']);
const hour=3600000, day=24*hour;
const zones=definitions.map(([,timeZone])=>new Intl.DateTimeFormat('en-US',{timeZone,timeZoneName:'longOffset'}));
function utc(local:number,index:number){
  const offset=(at:number)=>{
    const label=zones[index].formatToParts(at).find(p=>p.type==='timeZoneName')!.value;
    const [,sign,h,m]=label.match(/GMT([+-])(\d+):(\d+)/)??['','+','0','0'];
    return (sign==='-'?-1:1)*(Number(h)*60+Number(m))*60000;
  };
  return local-offset(local-offset(local));
}
const cache=new Map<number,{name:string;start:number;end:number}[][]>();
function windows(now:number){
  const today=Math.floor(now/day)*day;
  const found=cache.get(today);
  if(found)return found;
  const list=definitions.map(([name,,start,end],index)=>{
    const rows=[];
    for(let d=today-day;d<=today+(index===4?8:2)*day;d+=day){
      const date=new Date(d),iso=date.toISOString().slice(0,10);
      if(index===4&&([0,6].includes(date.getUTCDay())||holidays.has(iso)))continue;
      rows.push({name,start:utc(d+start*hour,index),end:utc(d+(index===4&&shortDays.has(iso)?13:end)*hour,index)});
    }
    return rows;
  });
  if(cache.size>=90)cache.clear();
  cache.set(today,list);
  return list;
}
export function sessionTrack(now:number){
  return windows(now).flatMap((rows,index)=>rows.filter(s=>s.end>now&&s.start<now+day)
    .map(s=>({index,start:Math.max(now,s.start),end:Math.min(now+day,s.end)})));
}
export function sessions(now:number){
  return windows(now).map(rows=>{
    const row=rows.find(s=>s.end>now)!;
    return {...row,active:row.start<=now,progress:Math.max(0,Math.floor(100*(now-row.start)/(row.end-row.start)))};
  });
}
export function sessionNames(at:number){return sessions(at).filter(s=>s.active).map(s=>s.name);}

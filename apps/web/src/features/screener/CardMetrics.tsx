import {useEffect,useState} from 'react';
import type {InstrumentMetrics} from '../../../../../packages/contracts/src/market.ts';
import {api} from '../../api.ts';

const amount=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const exactAmount=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const signed=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const rateFormat=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:4});
const fundingTime=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const timePart=(part:number)=>String(part).padStart(2,'0');

export function CardMetrics({id,count,status}:{id:string;count?:number;status?:string}) {
  const [metrics,setMetrics]=useState<InstrumentMetrics>();
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const request=new AbortController();
    let next:ReturnType<typeof setTimeout>;
    async function refresh() {
      let delay=60_000;
      try{
        const data=await api<InstrumentMetrics>('instrument-metrics?instrumentId='+encodeURIComponent(id),{signal:request.signal});
        if(!request.signal.aborted) {
          const now=Date.now();
          const untilFunding=(data.funding?.nextAt??now)-now;
          if(untilFunding>0) delay=Math.min(delay,untilFunding+1000);
          setMetrics(data);
          setNow(now);
        }
      }catch{
        // An unavailable refresh leaves the last known values visible.
      }finally{
        if(!request.signal.aborted) next=setTimeout(()=>void refresh(),delay);
      }
    }
    void refresh();
    return ()=>{clearTimeout(next);request.abort();};
  },[id]);
  const nextAt=metrics?.funding?.nextAt;
  useEffect(()=>{
    if(nextAt==null) return;
    const timer=setInterval(()=>setNow(Date.now()),15_000);
    return ()=>clearInterval(timer);
  },[nextAt]);
  const turnover=metrics?.turnover24h;
  const natr=metrics?.natr5m;
  const change=metrics?.priceChange24h;
  const correlation=metrics?.correlationBtc;
  const remaining=nextAt!=null&&nextAt>now?Math.ceil((nextAt-now)/60_000):undefined;
  const rate=remaining==null?undefined:metrics?.funding?.rate;
  return <footer>
    <span title={'Оборот за 24 ч'+(turnover==null?'':' · '+exactAmount.format(+turnover)+' USDT')}>{turnover==null?'—':amount.format(+turnover)}</span>
    <span title="Изменение цены за 24 ч" className={change==null||change===0?undefined:change>0?'positive':'negative'}>
      {change==null?'—':signed.format(change)+'%'}</span>
    <span title={count==null&&status?status:'Срабатывания этого правила за 24 ч'}>{count==null?'—':'×'+count}</span>
    <span title="Корреляция с BTCUSDT на этой бирже · изменения цены за 24 ч, шаг 5м">{correlation==null?'—':exactAmount.format(correlation)}</span>
    <span className="metric-natr" title="NATR 5м (14) · волатильность закрытых пятиминутных свечей">{natr==null?'—':exactAmount.format(natr)+'%'}</span>
    <span title="Ставка фандинга">{rate==null?'—':rateFormat.format(rate*100)+'%'}</span>
    <span title={'До следующего фандинга'+(nextAt==null?'':' · '+fundingTime.format(nextAt)+' МСК')}>
      {remaining==null?'—':timePart(Math.floor(remaining/60))+':'+timePart(remaining%60)}</span>
  </footer>;
}

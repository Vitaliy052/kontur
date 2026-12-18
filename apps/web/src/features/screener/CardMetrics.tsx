import {useVisibleEffect} from '../../visible-effect.ts';
import {useContext,useState} from 'react';
import {ChartScreenActive} from '../chart/chart-loading.ts';
import type {ReactNode} from 'react';
import type {InstrumentMetrics} from '../../../../../packages/contracts/src/market.ts';
import {api} from '../../api.ts';

const amount=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const exactAmount=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const signed=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const rateFormat=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:4});
const fundingTime=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const timePart=(part:number)=>String(part).padStart(2,'0');

export function MetricHint({description,className,children}:{description:string;className?:string;children:ReactNode}) {
  return <span className={className} tabIndex={0} data-tooltip={description}>{children}</span>;
}

export function CardMetrics({id,count,status,placement='footer'}:{id:string;count?:number;status?:string;placement?:'footer'|'header'}) {
  const [metrics,setMetrics]=useState<InstrumentMetrics>();
  const active=useContext(ChartScreenActive);
  const [now,setNow]=useState(Date.now);
  useVisibleEffect(()=>{
    if(!active)return;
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
  },[id,active]);
  const nextAt=metrics?.funding?.nextAt;
  useVisibleEffect(()=>{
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
  const inHeader=placement==='header';
  const Wrapper=inHeader?'div':'footer';
  return <Wrapper className={'card-metrics'+(inHeader?' card-metrics-inline':'')} role={inHeader?'group':undefined}
    aria-label={inHeader?'Показатели монеты':undefined}>
    <MetricHint description={'Оборот за 24 ч'+(turnover==null?'':' · '+exactAmount.format(+turnover)+' USDT')}>{turnover==null?'—':amount.format(+turnover)}</MetricHint>
    <MetricHint description="Изменение цены за 24 ч" className={change==null||change===0?undefined:change>0?'positive':'negative'}>
      {change==null?'—':signed.format(change)+'%'}</MetricHint>
    {!inHeader&&<MetricHint description={count==null&&status?status:import.meta.env?.MODE==='browser'?'Срабатывания этого правила с открытия страницы':'Срабатывания этого правила за 24 ч'}>{count==null?'—':'×'+count}</MetricHint>}
    {import.meta.env?.MODE!=='browser'&&<MetricHint description="Корреляция с BTCUSDT на этой бирже · изменения цены за 24 ч, шаг 5м">{correlation==null?'—':exactAmount.format(correlation)}</MetricHint>}
    <MetricHint className="metric-natr" description="NATR 5м (14) · волатильность закрытых пятиминутных свечей">{natr==null?'—':exactAmount.format(natr)+'%'}</MetricHint>
    {import.meta.env?.MODE!=='browser'&&<><MetricHint description="Ставка фандинга">{rate==null?'—':rateFormat.format(rate*100)+'%'}</MetricHint>
    <MetricHint description={'До следующего фандинга'+(nextAt==null?'':' · '+fundingTime.format(nextAt)+' МСК')}>
      {remaining==null?'—':timePart(Math.floor(remaining/60))+':'+timePart(remaining%60)}</MetricHint></>}
  </Wrapper>;
}

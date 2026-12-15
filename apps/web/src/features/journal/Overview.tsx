import {useState} from 'react';
import {calendarCells,shiftListingMonth} from '../listings/listing-agenda.ts';
import {amount,dailyStats,dateOf,dayKey,direction,duration,fmt,monthPeriod,shortDate,showRatio,time,tone,tradeKey,type Period,type Summary,type Trade} from './journal.ts';
import type {ReportData} from './Report.tsx';

export type StatsProps={s:Summary;base:number;open:(t:Trade)=>void;share:(data:ReportData)=>void};
export function Overview({s,base,open}:{s:Summary;base:number;open:(t:Trade)=>void}){
  const [cashback,setCashback]=useState('');
  const show=(v:number)=>amount(v,base);
  const metrics=[
    ['Чистая прибыль',show(s.pnl),base?fmt(s.pnl)+' USDT':'USDT',tone(s.pnl)],
    ['Винрейт',fmt(s.winrate)+'%',s.wins+' из '+s.count+' в плюс'],
    ['Профит-фактор',showRatio(s.factor),'Прибыль / убытки'],
    ['Макс. просадка',show(-s.drawdown),'От пика прибыли',tone(-s.drawdown)],
    ['Матожидание',show(s.expectancy),'На одну сделку'],
    ['В позиции',duration(s.held),'В среднем'],
    ['Сделок',String(s.count),s.longs+' лонг · '+(s.count-s.longs)+' шорт'],
    ['До расходов',show(s.gross),'Без фандинга'],
    ['Фандинг',show(s.funding),'Со знаком',tone(s.funding)],
    ['Комиссии',show(s.fees),'Расходы'],
    ['Восстановление',showRatio(s.recovery),'Прибыль / просадка'],
    ['Выигрыш / риск',showRatio(s.payoff),'Средний плюс / минус'],
  ];
  return <>
    <div className="j-metrics">{metrics.map(([name,value,legend,cls])=><div key={name}>
      <span>{name}</span><b className={cls}>{value}</b><small>{legend}</small></div>)}</div>
    <div className="j-panel j-between">
      <span>Средняя прибыль · <b className="j-up">{s.wins?show(s.avgWin):'—'}</b></span>
      <span>Средний убыток · <b className="j-down">{s.losses?show(-s.avgLoss):'—'}</b></span>
    </div>
    <div className="j-panel j-between">
      <div>Объём входов · {fmt(s.total)} USDT
        <small>{base?'Объём / депозит · в среднем '+fmt(s.total/s.count/base)+'×, максимум '+fmt(s.maxVolume/base)+'×':'Средний вход · '+fmt(s.total/s.count)+' USDT'}</small>
      </div>
      <label className="j-row">Возврат комиссий, % <input type="number" step="any" min={0} max={100} value={cashback} placeholder="0" onChange={event=>setCashback(event.target.value)}/>
        {cashback&&(+cashback>=0&&+cashback<=100?'Расчёт с возвратом '+show(s.pnl+s.fees*(+cashback)/100):'От 0 до 100%')}</label>
    </div>
    <div className="j-pair">
      <Curve field="pnl" s={s} base={base}/><Curve field="fees" s={s} base={base}/>
      <Curve field="drawdown" s={s} base={base}/>
      {base>0?<Curve field="balance" s={s} base={base}/>:<p>Для графика расчётного баланса укажите депозит на начало периода.</p>}
    </div>
    <div className="j-pair">{[s.best,s.worst].map((group,i)=><div key={i} className="j-panel">
      <h2>{i?'Самые убыточные':'Самые прибыльные'}</h2>
      {!group.length&&<p>Таких сделок нет</p>}
      {group.map(t=><button className="j-rank" key={tradeKey(t)} onClick={()=>open(t)}>
        <b>{t.symbol}</b><span>{direction(t)}</span><time>{time(t.openedAt)}</time><strong className={tone(t.pnl)}>{show(t.pnl)}</strong>
      </button>)}
    </div>)}</div>
  </>;
}

function Curve({s,base,field}:{s:Summary;base:number;field:'pnl'|'fees'|'drawdown'|'balance'}) {
  const [hover,setHover]=useState<number>();
  const series=field==='balance'?'pnl':field;
  const values=[0,...s.curve.map(v=>v[series])];
  const high=values.reduce((a,b)=>Math.max(a,b)),low=values.reduce((a,b)=>Math.min(a,b));
  const y=(value:number)=>137-124*(value-low)/(high-low||1),x=(i:number)=>600*i/s.count;
  const path='M0 '+y(0)+values.slice(1).map((value,i)=>'H'+x(i+1)+'V'+y(value)).join('');
  const label={pnl:'Накопленная прибыль',fees:'Накопленные комиссии',drawdown:'Просадка от пика',balance:'Депозит и закрытые сделки'}[field];
  const point=s.curve[hover??-1]??s.curve.at(-1)!;
  return <section className="j-panel">
    <div className="j-between"><h2>{label}</h2><b>{field==='balance'?fmt(base+point.pnl)+' USDT':amount(point[series],base)}</b></div>
    <svg viewBox="0 0 604 150" preserveAspectRatio="none" className={'j-curve '+(field==='fees'?'j-gold':field==='drawdown'?'j-down':tone(s.pnl))} aria-label={label} role="img"
      onPointerLeave={()=>setHover(undefined)} onPointerMove={event=>{
        const rect=event.currentTarget.getBoundingClientRect();
        setHover(Math.max(0,Math.round((event.clientX-rect.left)/rect.width*s.count)-1));
      }}>
      {[13,75,137,y(0)].map((h,i)=><path key={i} stroke="var(--border)" d={'M0 '+h+'H600'}/>)}
      <path d={path+'V'+y(0)+'Z'} fill="currentColor" opacity=".13"/>
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2"/>
      <circle cx={x(hover!==undefined&&hover<s.count?hover+1:s.count)} cy={y(point[series])} r={4} fill="currentColor"/>
    </svg>
    <div className="j-between"><small>{time(s.curve[0].at)}</small><small>{time(point.at)}</small></div>
  </section>;
}

export function Calendar({s,base,month,change,share,select,day}:{s:Summary;base:number;month:string;change:(p:Period)=>void;share:StatsProps['share'];select:(d:string)=>void;day:string}) {
  const stats=dailyStats(s.trades);
  const days=new Map(stats.days.map(d=>[d.key,d]));
  const peak=stats.days.reduce((a,d)=>Math.max(a,Math.abs(d.pnl)),0);
  const title=dateOf(month+'-01').toLocaleDateString('ru-RU',{year:'numeric',month:'long',timeZone:'UTC'});
  const describe=(row:typeof stats.best)=>row?shortDate(row.key).slice(0,5)+' · '+amount(row.pnl,base):'—';
  return <div className="j-panel j-stack">
    <div className="j-between">
      <div className="j-row">
        <button aria-label="Предыдущий месяц" onClick={()=>change(monthPeriod(shiftListingMonth(month,-1)))}>‹</button>
        <h2>{title}</h2>
        <button aria-label="Следующий месяц" onClick={()=>change(monthPeriod(shiftListingMonth(month,1)))}>›</button>
        <button onClick={()=>change(monthPeriod(dayKey(Date.now()).slice(0,7)))}>Текущий месяц</button>
      </div>
      <button disabled={!s.count} onClick={()=>share({title:'Календарь · '+title,summary:s,month})}>Календарь PNG</button>
    </div>
    <div className="j-calendar">
      {['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d=><small key={d}>{d}</small>)}
      {calendarCells(month).map(({key,day:n,inMonth})=>{
        const d=days.get(key);
        if(!inMonth)return <div key={key}/>;
        if(!d)return <div key={key} className="j-cell">{n}</div>;
        const pct=9+Math.round(22*Math.abs(d.pnl)/(peak||1));
        return <button className={'j-cell '+tone(d.pnl)} key={key} aria-pressed={day===key}
          style={{background:'color-mix(in srgb, currentColor '+pct+'%, transparent)'}}
          title={shortDate(key)+' · '+amount(d.pnl,base)+' · сделок '+d.count}
          onClick={()=>select(day===key?'':key)}>
          {n}<b>{amount(d.pnl,base)}</b><small>{d.count} сд.</small>
        </button>;
      })}
    </div>
    {s.count>0&&<div className="j-metrics">
      <div>Торговых дней<b>{days.size}</b><small>Плюс {stats.green} · минус {stats.red}</small></div>
      <div>Лучший день<b>{describe(stats.best)}</b></div>
      <div>Худший день<b>{describe(stats.worst)}</b></div>
      <div>За активный день<b>{amount(s.pnl/days.size,base)}</b><small>В среднем</small></div>
      <div>Серии дней<b>{stats.bestRun} / {stats.worstRun}</b><small>В плюс / в минус</small></div>
      <div>Пик активности<b>{shortDate(stats.active.key).slice(0,5)}</b><small>Сделок {stats.active.count}</small></div>
    </div>}
  </div>;
}

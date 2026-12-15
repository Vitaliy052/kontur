import {useMemo,useState} from 'react';
import {z} from 'zod';
import {exchangeNames} from '../../../../../packages/contracts/src/exchanges.ts';
import type {Signal} from '../../../../../packages/contracts/src/wire.ts';
import {ruleLabels} from '../settings/Settings.tsx';
import {sessionNames} from '../sessions/schedule.ts';
import {storage} from '../../storage.ts';
import {Calendar,Overview} from './Overview.tsx';
import {Deal} from './Deal.tsx';
import {Report,type ReportData} from './Report.tsx';
import {Sources,useAccounts} from './Sources.tsx';
import {amount,dayKey,direction,duration,fmt,inPeriod,monday,monthPeriod,shiftDay,shortDate,showRatio,summarize,time,tone,tradeKey,type Trade,type Memo,type Period} from './journal.ts';
import './journal.css';

const storeKey='kontur.journal.v1';
type LocalData={csv:Trade[];memos:Record<string,Memo>};
const savedSchema=z.object({
  csv:z.array(z.object({id:z.string(),accountId:z.literal('csv'),exchange:z.enum(['bybit','binance','okx']),symbol:z.string(),side:z.enum(['long','short']),
    openedAt:z.number(),closedAt:z.number(),entry:z.number(),exit:z.number(),qty:z.number(),fees:z.number(),funding:z.number(),gross:z.number(),pnl:z.number(),fills:z.array(z.never())})),
  memos:z.record(z.string(),z.object({note:z.string(),tags:z.array(z.string()),link:z.object({
    id:z.string(),ruleId:z.enum(Object.keys(ruleLabels) as Signal['ruleId'][]),instrumentId:z.string(),marketAt:z.number()}).optional()}))
});
function readLocal():LocalData {
  try{return savedSchema.parse(JSON.parse(storage.getItem(storeKey)??'null'));}
  catch{return {csv:[],memos:{}};}
}
const views=['Обзор','Календарь','Аналитика','Сделки'] as const;
const dimensions=['Неделя','День','Час входа','Сессия','Инструмент','Правило','Сторона','Метка'] as const;
const emptyPeriod={from:'',to:''};
const hour=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
const choices=(arr:string[])=>[...new Set(arr)].sort().map(x=><option key={x}>{x}</option>);
type Props={csrf:string;signals:readonly Signal[];onChart:(id:string,at:number)=>void};

export function Journal({csrf,signals,onChart}:Props){
  const accounts=useAccounts(csrf);
  const {snapshot}=accounts;
  const [local,setLocal]=useState(readLocal);
  const [expanded,setExpanded]=useState<boolean>();
  const [period,setPeriod]=useState<Period>(emptyPeriod);
  const [view,setView]=useState<typeof views[number]>('Обзор');
  const [deposit,setDeposit]=useState('');
  const [account,setAccount]=useState(''),[venue,setVenue]=useState(''),[side,setSide]=useState(''),[symbol,setSymbol]=useState(''),[tag,setTag]=useState('');
  const [status,setStatus]=useState(''),[rule,setRule]=useState('');
  const [day,setDay]=useState('');
  const [limit,setLimit]=useState(50);
  const [selected,setSelected]=useState<Trade>();
  const [report,setReport]=useState<ReportData>();
  const [dimension,setDimension]=useState<typeof dimensions[number]>('Неделя');
  const [group,setGroup]=useState('');
  const {csv,memos}=local;
  const all=useMemo(()=>[...snapshot.trades,...csv].sort((a,b)=>(b.closedAt??b.openedAt)-(a.closedAt??a.openedAt)),[snapshot,csv]);
  const names=new Map(snapshot.accounts.map(a=>[a.id,a.name]));
  names.set('csv','CSV');
  const showSources=expanded??(!all.length&&!snapshot.accounts.length);
  const today=dayKey(Date.now());
  const month=(period.from||period.to||today).slice(0,7);
  const base=+deposit>0&&Number.isFinite(+deposit)?+deposit:0;
  const unit=base?'% от депозита':'USDT';
  const save=(value:LocalData)=>{
    try{localStorage.setItem(storeKey,JSON.stringify(value));}
    catch{throw Error('Не удалось сохранить данные. Проверьте доступ и свободное место в хранилище браузера.');}
    setLocal(value);
  };
  const clearSelection=()=>{setDay('');setGroup('');setLimit(50);};
  function change(p:Period){
    setPeriod(p);clearSelection();
  }
  function reset(){
    setTag('');setSide('');setAccount('');setSymbol('');setVenue('');setRule('');setStatus('');
    change(view==='Календарь'?monthPeriod(month):emptyPeriod);
  }
  const filtered=!!(tag||side||account||symbol||venue||rule||status);
  const rows=useMemo(()=>all.filter(t=>{
    if((account&&account!==t.accountId)||(side&&side!==t.side)||(venue&&venue!==t.exchange)||(symbol&&!t.symbol.includes(symbol.toUpperCase())))return false;
    const memo=memos[tradeKey(t)];
    if(tag&&!memo?.tags.includes(tag)||rule&&rule!==(memo?.link?.ruleId??'none'))return false;
    if(status==='open'&&t.closedAt!==null||status==='closed'&&t.closedAt===null||status==='won'&&(t.closedAt===null||t.pnl<=0)||status==='lost'&&(t.closedAt===null||t.pnl>=0))return false;
    return inPeriod(t,period);
  }),[all,account,side,venue,symbol,tag,rule,status,period,memos]);
  const s=useMemo(()=>summarize(rows),[rows]);
  const groups=useMemo(()=>{
    if(view!=='Аналитика')return [];
    const map=new Map<string,Trade[]>();
    for(const t of s.trades) {
      const memo=memos[tradeKey(t)];
      let keys:string[];
      switch(dimension){
        case 'Час входа':keys=[hour.format(t.openedAt).slice(0,2)+':00'];break;
        case 'Сессия':keys=sessionNames(t.openedAt);if(!keys.length)keys=['Вне сессий'];break;
        case 'Инструмент':keys=[t.symbol];break;
        case 'Правило':keys=[memo?.link?ruleLabels[memo.link.ruleId]:'Без сигнала'];break;
        case 'Сторона':keys=[direction(t)];break;
        case 'Метка':keys=memo?.tags.length?memo.tags:['Без меток'];break;
        case 'День':keys=[dayKey(t.closedAt!)];break;
        case 'Неделя':keys=[monday(dayKey(t.closedAt!))];break;
      }
      for(const key of keys){
        if(!map.has(key))map.set(key,[]);
        map.get(key)!.push(t);
      }
    }
    return [...map.entries()].map(([key,trades])=>({key,stats:summarize(trades)}))
      .sort((a,b)=>dimension==='Час входа'?a.key.localeCompare(b.key):dimension==='День'||dimension==='Неделя'?b.key.localeCompare(a.key):b.stats.pnl-a.stats.pnl);
  },[s,dimension,memos,view]);
  const subset=group?groups.find(g=>g.key===group)?.stats:day?summarize(rows.filter(t=>t.closedAt!==null&&dayKey(t.closedAt)===day)):undefined;
  const visible=subset?[...subset.trades].reverse():rows;
  const label=(key:string)=>dimension==='Неделя'?shortDate(key)+' – '+shortDate(shiftDay(key,6)):dimension==='День'?shortDate(key):key;
  const share=(data:ReportData)=>setReport({...data,filtered:filtered||data.filtered});
  const dates=(period.from?shortDate(period.from):s.count?shortDate(dayKey(s.trades[0].closedAt!)):'…')+' – '+(period.to?shortDate(period.to):s.count?shortDate(dayKey(s.trades.at(-1)!.closedAt!)):'…');
  const errors=snapshot.accounts.filter(a=>a.error);
  return <section className="journal j-stack">
    <div className="j-between">
      <div><h1>Дневник</h1><small>Закрытые сделки · МСК · {unit}</small></div>
      <div className="j-row">
        <button aria-expanded={showSources} onClick={()=>setExpanded(!showSources)}>Счета и CSV{snapshot.accounts.length?' · '+snapshot.accounts.length:''}</button>
        <button disabled={!s.count} className="primary" onClick={()=>share({title:'Итоги · '+dates,summary:s})}>Отчёт PNG</button>
      </div>
    </div>
    {accounts.error&&<p role="alert" className="error">{accounts.error}</p>}
    {!!errors.length&&<p role="alert" className="error">Проверьте синхронизацию счетов ({errors.map(a=>a.name).join(', ')}). Данные могут быть неполными.</p>}
    {showSources&&<Sources accounts={accounts} csv={csv} onCsv={next=>{
      const remaining={...memos};
      if(!next.length)for(const t of csv)delete remaining[tradeKey(t)];
      save({csv:next,memos:remaining});reset();
    }}/>}
    {!all.length?<div className="j-panel">
      <h2>{!accounts.ready&&!accounts.error?'Загружаем сделки…':snapshot.accounts.length?'Пока нет сделок':'Добавьте сделки для первого отчёта'}</h2>
      <p>После импорта здесь появятся календарь прибыли, статистика и разбор каждой сделки.</p>
    </div>:<>
      <div className="j-between">
        <div className="segment">{views.map(v=><button key={v} aria-pressed={v===view} onClick={()=>{
          if(v==='Календарь')change(monthPeriod((period.to||dayKey(s.trades.at(-1)?.closedAt??Date.now())).slice(0,7)));
          clearSelection();setView(v);
        }}>{v}</button>)}</div>
        <label className="j-row">Депозит на начало периода
          <input type="number" step="any" min={0} aria-label="Депозит на начало периода" placeholder="USDT" value={deposit} onChange={e=>setDeposit(e.target.value)}/>
          {deposit&&!base&&<span className="error">Введите сумму больше нуля</span>}
        </label>
      </div>
      <div className="j-panel j-stack">
        {view!=='Календарь'&&<div className="j-row">
          <div className="segment">
            {([['Сегодня',today,today],['Неделя',monday(today),today],['7 дней',shiftDay(today,-6),today],['30 дней',shiftDay(today,-29),today],['Месяц',today.slice(0,7)+'-01',today],['Всё','','']] as const).map(([name,from,to])=>
              <button key={name} aria-pressed={period.from===from&&period.to===to} onClick={()=>change({from,to})}>{name}</button>)}
          </div>
          <input type="date" aria-label="Начало периода" value={period.from} onChange={e=>change({...period,from:e.target.value})}/>—
          <input type="date" aria-label="Конец периода" value={period.to} onChange={e=>change({...period,to:e.target.value})}/>
          {period.to&&period.from>period.to&&<span className="error">Начало периода позже конца</span>}
        </div>}
        <div className="j-row" onChange={clearSelection}>
          <select aria-label="Счёт" value={account} onChange={e=>setAccount(e.target.value)}><option value="">Все счета</option>
            {[...names].filter(([id])=>id!=='csv'||csv.length).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
          <select aria-label="Биржа для фильтра" value={venue} onChange={e=>setVenue(e.target.value)}><option value="">Все биржи</option>
            {(['binance','bybit','okx'] as const).map(x=><option value={x} key={x}>{exchangeNames[x]}</option>)}</select>
          <input type="search" aria-label="Тикер" placeholder="Тикер" value={symbol} onChange={e=>setSymbol(e.target.value.trim())}/>
          <select aria-label="Направление" value={side} onChange={e=>setSide(e.target.value)}><option value="">Обе стороны</option><option value="long">Лонг</option><option value="short">Шорт</option></select>
          <select aria-label="Результат" value={status} onChange={e=>setStatus(e.target.value)}>
            <option value="">Все сделки</option><option value="closed">Закрытые</option><option value="open">Открытые</option>
            <option value="won">Прибыльные</option><option value="lost">Убыточные</option></select>
          <select aria-label="Метка" value={tag} onChange={e=>setTag(e.target.value)}><option value="">Все метки</option>{choices(Object.values(memos).flatMap(m=>m.tags))}</select>
          <select aria-label="Правило" value={rule} onChange={e=>setRule(e.target.value)}><option value="">Все правила</option><option value="none">Без сигнала</option>
            {Object.entries(ruleLabels).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select>
          <button onClick={reset}>Сбросить</button>
        </div>
      </div>
      <div className="j-between">
        <span>Закрыто {s.count} · открыто {rows.length-s.count} · <b className={tone(s.pnl)}>{s.count?amount(s.pnl,base)+(base?'':' USDT'):'—'}</b></span>
        <small>Статистика по дате закрытия, открытые позиции по дате входа</small>
      </div>
      {view==='Календарь'&&<Calendar s={s} month={month} change={change} select={setDay} day={day} base={base} share={share}/>}
      {view==='Обзор'&&!!s.count&&<Overview s={s} base={base} open={setSelected}/>}
      {view==='Аналитика'&&!!s.count&&<div className="j-panel j-stack">
        <div className="j-row">{dimensions.map(d=><button key={d} aria-pressed={d===dimension} onClick={()=>{setDimension(d);setGroup('');}}>{d}</button>)}</div>
        {dimension==='Сессия'&&<small>По времени входа. Одновременные сессии учитываются отдельно.</small>}
        {dimension==='Метка'&&<small>Одна сделка может входить в несколько групп.</small>}
        {dimension==='Неделя'&&<small>С понедельника по воскресенье, в пределах выбранного периода.</small>}
        <div className="j-scroll"><table>
          <thead><tr>{[dimension,'Сделок','Чистая прибыль','Винрейт','Профит-фактор','Матожидание','В позиции','Отчёт'].map(h=><th key={h}>{h}</th>)}</tr></thead>
          <tbody>{groups.map(({key,stats:g})=><tr key={key}>
            <td><button aria-pressed={group===key} onClick={()=>setGroup(group===key?'':key)}>{label(key)}</button></td>
            <td>{g.count}</td><td className={tone(g.pnl)}>{amount(g.pnl,base)}</td><td>{fmt(g.winrate)}%</td><td>{showRatio(g.factor)}</td>
            <td>{amount(g.expectancy,base)}</td><td>{duration(g.held)}</td>
            <td><button onClick={()=>share({title:dimension+' · '+label(key),summary:g,week:dimension==='Неделя'?key:undefined,filtered:!!(period.from||period.to)})}>PNG</button></td>
          </tr>)}</tbody>
        </table></div>
      </div>}
      {(!s.count||view==='Сделки'||view==='Обзор'||subset)&&<div className="j-panel j-stack">
        <div className="j-between"><h2>{subset?day?shortDate(day):label(group):'Сделки'} · {visible.length}</h2>
          {subset&&<div className="j-row">
            <b className={tone(subset.pnl)}>{amount(subset.pnl,base)}</b> Винрейт {fmt(subset.winrate)}%
            <button disabled={!subset.count} onClick={()=>share({title:day?shortDate(day):label(group),summary:subset})}>PNG</button>
            <button onClick={clearSelection}>Закрыть</button>
          </div>}
        </div>
        {!visible.length?<p>Нет сделок по выбранным фильтрам.</p>:<div className="j-scroll"><table>
          <thead><tr>{['Инструмент','Счёт','Сторона','Вход · МСК','Выход · МСК','В позиции','Цена входа → выхода','Комиссии','Фандинг','Чистая прибыль','Сигнал / метки'].map(h=><th key={h}>{h}</th>)}</tr></thead>
          <tbody>{visible.slice(0,limit).map(t=>{
            const memo=memos[tradeKey(t)];
            return <tr key={tradeKey(t)} onClick={()=>setSelected(t)} className="j-click">
              <td><button>{t.symbol}</button> <span className="exchange">{exchangeNames[t.exchange]}</span></td>
              <td>{names.get(t.accountId)}</td><td>{direction(t)}</td><td>{time(t.openedAt)}</td>
              <td>{t.closedAt===null?'Открыта':time(t.closedAt)}</td><td>{t.closedAt===null?'—':duration(t.closedAt-t.openedAt)}</td>
              <td>{t.entry} → {t.exit??'—'}</td><td>{amount(t.fees,base)}</td><td>{amount(t.funding,base)}</td>
              <td className={tone(t.pnl)}>{t.closedAt!==null?amount(t.pnl,base):'—'}</td>
              <td>{memo?.link&&ruleLabels[memo.link.ruleId]} {memo?.tags.join(' · ')} {memo?.note&&'✎'}</td>
            </tr>;
          })}</tbody>
        </table></div>}
        {visible.length>limit&&<button onClick={()=>setLimit(limit+100)}>Показать ещё</button>}
      </div>}
    </>}
    {selected&&<Deal trade={selected} signals={signals} memo={memos[tradeKey(selected)]} onChart={onChart} onClose={()=>setSelected(undefined)}
      onShare={()=>share({title:selected.symbol+' · '+exchangeNames[selected.exchange],trade:selected,summary:summarize([selected])})}
      onSave={memo=>save({csv,memos:{...memos,[tradeKey(selected)]:memo}})}/>}
    {report&&<Report data={report} deposit={base} onClose={()=>setReport(undefined)}/>}
  </section>;
}

import {useEffect,useRef,useState} from 'react';
import {exchangeNames} from '../../../../../packages/contracts/src/exchanges.ts';
import {chartFrames,frameMs,frameBucket} from '../../../../../packages/contracts/src/time.ts';
import type {Signal} from '../../../../../packages/contracts/src/wire.ts';
import {ruleLabels} from '../settings/Settings.tsx';
import {useChartHistory} from '../chart/use-chart-history.ts';
import {chartArchiveDays} from '../chart/chart-data.ts';
import {candidates,direction,duration,fmt,instrument,signed,time,tone,type Memo,type Trade} from './journal.ts';

export type DetailProps={
  trade:Trade;signals:readonly Signal[];memo?:Memo;onSave:(memo:Memo)=>void;
  onClose:()=>void;onChart:(id:string,at:number)=>void;onShare:()=>void;
};
const signalLabel=(link:NonNullable<Memo['link']>)=>ruleLabels[link.ruleId]+' · '+time(link.marketAt);
export function Deal({trade:t,signals,memo,onSave,onClose,onChart,onShare}:DetailProps){
  const dialog=useRef<HTMLDialogElement>(null);
  const [note,setNote]=useState(memo?.note??''),[tags,setTags]=useState(memo?.tags.join(', ')??'');
  const [link,setLink]=useState(memo?.link),[error,setError]=useState('');
  const [now]=useState(Date.now);
  const exitAt=t.closedAt??now,id=instrument(t),supported=t.exchange!=='okx';
  const frame=chartFrames.find(f=>exitAt-t.openedAt<frameMs(f)*85)??'1d',step=frameMs(frame);
  const at=Math.min(now,exitAt+12*step);
  const history=useChartHistory(id,frame,120,supported,false,false,at,chartArchiveDays(frame,120));
  const options=candidates(t,[...new Map([...signals,...history?.chart?.signals??[]].map(s=>[s.id,s])).values()]);
  const from=frameBucket(t.openedAt,frame)-14*step;
  const bars=history?.chart?.bars.filter(b=>b.openAt>=from&&b.openAt<=at)??[];
  const low=Math.min(t.entry,t.exit??t.entry,...bars.map(b=>+b.low)),high=Math.max(t.entry,t.exit??t.entry,...bars.map(b=>+b.high));
  const x=(ms:number)=>20+(ms-from)/(at-from)*840;
  const y=(price:number)=>203-(price-low)/(high-low||1)*154;
  const held=bars.filter(b=>b.openAt>=frameBucket(t.openedAt,frame)&&b.openAt<=frameBucket(exitAt,frame));
  const complete=held.length>0&&held[0].openAt===frameBucket(t.openedAt,frame)&&held.at(-1)!.openAt===frameBucket(exitAt,frame)&&held.every((b,i)=>!i||b.openAt===held[i-1].openAt+step);
  const deviations=held.flatMap(b=>[+b.low,+b.high].map(price=>(price/t.entry-1)*100*(t.side==='long'?1:-1)));
  const width=Math.max(1,step/(at-from)*560);
  useEffect(()=>{dialog.current?.showModal();},[]);
  const save=()=>{
    try{onSave({note:note.trim(),tags:[...new Set(tags.split(',').map(s=>s.trim()).filter(Boolean))],link});onClose();}
    catch(e){setError((e as Error).message);}
  };
  return <dialog aria-label="Разбор сделки" ref={dialog} onClose={onClose} className="j-dialog">
    <div className="j-stack">
      <div className="j-between">
        <h2>{t.symbol} · {direction(t)} <span className="exchange">{exchangeNames[t.exchange]}</span></h2>
        <div className="j-row">
          {supported&&<button onClick={()=>{onClose();onChart(id,t.openedAt);}}>К графику</button>}
          {t.closedAt!==null&&<button onClick={onShare}>PNG сделки</button>}
          <button onClick={onClose}>Закрыть</button>
        </div>
      </div>
      <div className="j-between">
        <div>Вход · {t.entry}<small>{time(t.openedAt)} МСК</small></div>
        <div>Выход · {t.exit??'—'}<small>{t.closedAt!==null?time(t.closedAt)+' МСК':'Позиция открыта'}</small></div>
        <div>{duration(exitAt-t.openedAt)}<small>Количество · {t.qty}</small></div>
        <div className={tone(t.pnl)}>{signed(t.pnl)} USDT<small>{t.closedAt===null?'Промежуточный PnL':'Чистая прибыль'}</small></div>
      </div>
      {bars.length>0?<div>
        <svg className="j-bars" viewBox="0 0 880 250" role="img" aria-label="Свечи с отмеченными входом и выходом">
          {bars.map(b=>{
            const px=x(b.openAt),o=y(+b.open),c=y(+b.close);
            return <g key={b.openAt} className={tone(+b.close-+b.open)}>
              <title>{time(b.openAt)+' · '+[b.open,b.high,b.low,b.close].join(' / ')}</title>
              <path d={'M'+px+' '+y(+b.high)+'V'+y(+b.low)} stroke="currentColor"/>
              <rect x={px-width/2} width={width} y={Math.min(o,c)} height={Math.max(1,Math.abs(c-o))} fill="currentColor"/>
            </g>;
          })}
          {t.fills.map((fill,i)=>{
            const buy=fill.side==='buy',entry=buy===(t.side==='long');
            return <path key={'fill'+i} transform={'translate('+x(frameBucket(fill.at,frame))+' '+y(fill.price)+')'}
              d={buy?'M0 0l-5 9h10Z':'M0 0l-5 -9h10Z'} fill={buy?'var(--positive,#66e5ba)':'var(--negative,#ff7a91)'}>
              <title>{(entry?(i?'Добор':'Вход'):'Выход')+' · '+time(fill.at)+' · '+fill.qty+' × '+fill.price}</title>
            </path>;
          })}
          {[t.entry,t.closedAt===null?null:t.exit].map((p,i)=>{
            if(p===null)return null;
            const px=x(frameBucket(i?exitAt:t.openedAt,frame));
            return <g key={i} fill={i?'var(--warning,#ffd080)':'var(--info-text,#87c6ff)'}>
              <path strokeDasharray="4 4" stroke="currentColor" d={'M'+px+' 30V220'}/>
              <circle cx={px} cy={y(p)} r={6}/>
              <text x={px} y={i?242:20} textAnchor={px>650?'end':'start'} fontSize={17}>{i?'Выход':'Вход'} · {p}</text>
            </g>;
          })}
        </svg>
        {complete&&<div className="j-row">
          <span className="j-up">По позиции {signed(Math.max(0,...deviations))}%</span>
          <span className="j-down">Против позиции {signed(Math.min(0,...deviations))}%</span>
          <small>Оценка от средней цены входа по экстремумам свечей, включая целиком свечи входа и выхода</small>
        </div>}
        <small>Свечи {frame} · средние цены входа и выхода{bars.some((b,i)=>i>0&&b.openAt-bars[i-1].openAt>step)||bars[0].openAt>t.openedAt||bars.at(-1)!.openAt+step<exitAt?' · есть пропуски в истории':''}</small>
      </div>:<small>{!supported?'График OKX недоступен.':history?.chart||history?.unavailable?'Свечи за период недоступны.':'Загружаем свечи…'}</small>}
      <p>До расходов {signed(t.gross)} · комиссии {fmt(t.fees)} · фандинг {signed(t.funding)} USDT</p>
      {!!t.fills.length&&<details><summary>Исполнения ({t.fills.length})</summary>
        <div className="j-scroll"><table><thead><tr>{['МСК','Сторона','Цена','Кол-во','Комиссия'].map(h=><th key={h}>{h}</th>)}</tr></thead>
          <tbody>{t.fills.map((f,i)=><tr key={i}><td>{time(f.at)}</td><td>{f.side==='buy'?'Покупка':'Продажа'}</td><td>{f.price}</td><td>{f.qty}</td><td>{fmt(f.fee)}</td></tr>)}</tbody>
        </table></div></details>}
      <label>Сигнал за час до входа · {options.length} из доступной истории
        <select value={link?.id??''} onChange={event=>{
          const s=options.find(s=>s.id===event.target.value);
          setLink(s?{id:s.id,instrumentId:s.instrumentId,ruleId:s.ruleId,marketAt:s.marketAt}:undefined);
        }}>
          <option value="">Не связывать с сигналом</option>
          {link&&!options.some(o=>o.id===link.id)&&<option value={link.id}>{signalLabel(link)}</option>}
          {options.map(s=><option key={s.id} value={s.id}>{signalLabel(s)}</option>)}
        </select>
      </label>
      <label>Метки через запятую<input maxLength={240} placeholder="Пробой, ранний выход" value={tags} onChange={e=>setTags(e.target.value)}/></label>
      <label>Заметка<textarea maxLength={4000} rows={3} value={note} onChange={e=>setNote(e.target.value)} placeholder="Почему вошёл? Что изменю в следующий раз?"/></label>
      {error&&<p role="alert" className="error">{error}</p>}
      <div className="j-between"><small>Сохранение в этом браузере</small><button className="primary" onClick={save}>{link?'Подтвердить связь и сохранить':'Сохранить'}</button></div>
    </div>
  </dialog>;
}

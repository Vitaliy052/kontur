import {useEffect,useState} from 'react';
import type {DensityLevel,HiddenDensity} from '../../../../../packages/contracts/src/density.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import {FavoriteButton,useFavorites} from '../watchlist/Favorites.tsx';
import {ChartOpenButtons} from '../chart/ChartOpenButtons.tsx';
import {LiveChart} from '../chart/LiveChart.tsx';
import {ScreenerChart} from '../chart/ScreenerChart.tsx';
import {InstrumentPlots} from '../chart/InstrumentPlots.tsx';
import type {ChartCache} from '../chart/chart-cache.ts';
import {Timeframes} from '../chart/Timeframes.tsx';
import {SelectedDensity,shortAmount,useDensities} from './feed.tsx';
import './density.css';

const sortKeys={distance:'До цены',amount:'USDT',since:'Стоит',ratio:'К соседям',score:'Балл'};
const reasons:Record<HiddenDensity['reason'],string>={
  distance:'Далеко',mirror:'Зеркальная пара',mirrorMemory:'Память ММ',ladder:'Лесенка',following:'За ценой',score:'Ниже порога',limit:'Есть сильнее',
};
function reason(l:HiddenDensity){
  if(l.reason==='mirrorMemory'&&l.memoryLeftSec)return reasons.mirrorMemory+' · '+l.memoryLeftSec+' с';
  return l.reason==='distance'&&l.reach
    ?'Далеко · '+l.distance.toFixed(3)+'% > '+l.reach.maxDistance.toFixed(3)+'%'
    :reasons[l.reason];
}
function breakdown(l:DensityLevel){
  if(!l.parts)return;
  const p=l.parts;
  return 'Из 100 · к порогу '+p.strength.toFixed(1)+' · к соседям '+p.ratio.toFixed(1)+' · размер '+p.largest.toFixed(1)+
    ' · возраст '+p.age.toFixed(1)+' · оборот '+p.flow.toFixed(1)+' · удержание '+p.hold.toFixed(1)+
    ' · пополнения '+p.refill.toFixed(1)+(p.penalty?' · штраф '+p.penalty:'');
}
type Sort=keyof typeof sortKeys;
const age=(ms:number)=>{
  const seconds=Math.max(0,Math.floor(ms/1000));
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
};
const symbol=(id:string)=>id.split(':')[2];
const fmt=(n:number)=>shortAmount.format(n);
export function DensityBoard({charts,initialDepth,onSelect,onOpen,onSettings,onMark,initialLevel}:{
  initialLevel?:Pick<DensityLevel,'id'|'instrument'>;
  charts:ChartCache;initialDepth:number;onSelect:(id:string)=>void;onSettings:()=>void;onMark:(id:string)=>void;
  onOpen:(id:string,frame:ChartFrame,ids:string[],expanded:boolean)=>void;
}){
  const {feed,lastGood,error,config}=useDensities();
  const [sort,setSort]=useState<{key:Sort;asc:boolean}>({key:'score',asc:false});
  const [side,setSide]=useState<'all'|'bid'|'ask'>('all');
  const [onlyMarked,mark]=useState(false),favorites=useFavorites();
  const [frame,setFrame]=useState<ChartFrame>('1m'),[multi,setMulti]=useState(false);
  const [picked,pick]=useState<Pick<DensityLevel,'id'|'instrument'>|undefined>(initialLevel);
  useEffect(()=>{
    if(initialLevel)document.querySelector('.density-entry[data-current="true"]')?.scrollIntoView({block:'nearest'});
  },[initialLevel]);
  const matches=(l:Pick<DensityLevel,'instrument'|'side'>)=>(side==='all'||l.side===side)&&(!onlyMarked||favorites.includes(l.instrument));
  const rows=(feed?.levels??[]).filter(matches)
    .sort((a,b)=>(a[sort.key]-b[sort.key])*(sort.asc?1:-1)||a.distance-b.distance||a.id.localeCompare(b.id));
  const hidden=(feed?.hidden??[]).filter(matches).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
  const excluded=hidden.find(l=>l.id===picked?.id);
  const selected=picked?rows.find(l=>l.id===picked.id):rows[0];
  const following=feed?.ready[0]??feed?.selected[0];
  const id=picked?.instrument??selected?.instrument??(following?'binance:usdt-perp:'+following:undefined);
  useEffect(()=>{onSelect(id??'');},[id,onSelect]);
  useEffect(()=>{if(!picked&&selected)pick({id:selected.id,instrument:selected.instrument});},[picked,selected]);
  const ids=[...new Set(rows.map(l=>l.instrument))];
  const open=(expanded:boolean,next=frame)=>{if(id)onOpen(id,next,ids,expanded);};
  const empty=!config.enabled?'Поиск плотностей выключен':error?error:
    !feed?'Загружаю плотности…':feed.state==='off'?'Включите Binance и поиск плотностей в настройках':
    feed.state==='local'?'В локальном режиме стаканы отключены':feed.state==='empty'?'Нет монет, проходящих отбор':
    feed.state==='warming'?'Собираю минутные свечи и сделки…':feed.state==='reconnecting'?'Синхронизирую стаканы Binance…':
    hidden.length?'Все уровни скрыты фильтрами. Причины в списке ниже.':feed.levels.length?'Нет уровней по этим фильтрам':'Нет подтверждённых плотностей';
  return <section className="density" aria-label="Плотности Binance">
    <div className="density-tools obs-tools">
      <strong>Binance</strong>
      <span role="status" data-tooltip={feed?'Свежие стаканы из настроенного лимита · проверено '+feed.checked+' из '+feed.total+
        ' · прошли отбор '+feed.ranked+(feed.health&&config.adaptiveDistance?' · с NATR '+feed.health.booksWithRange:''):undefined}>
        {feed?'Стаканы '+feed.ready.length+' / '+config.limit+' · Выбрано '+feed.selected.length:'—'}
      </span>
      {feed?.catalogueStale&&<span role="status">Каталог устарел · отбор приостановлен</span>}
      {feed&&feed.selected.length>feed.ready.length&&<span role="status">Ожидают данных · {feed.selected.length-feed.ready.length}</span>}
      {feed?.health&&<span data-tooltip={'Переподключений · '+feed.health.reconnects+' · Восстановлений подписок · '+(feed.health.resubscriptions??0)+' · Разрывов последовательности · '+feed.health.gaps+
        (feed.health.lastIssue?' · Последнее событие · '+feed.health.lastIssue:'')}>Потоки {feed.health.open}/{feed.health.groups}</span>}
      {config.scope==='wide'&&feed&&<span data-tooltip="Строгий отбор проходит по обороту и NATR. Остальные места занимают активные по сделкам монеты.">In Play · {feed.priority??0}</span>}
      {!!feed?.shallow.length&&<span data-tooltip={'Недостаточно данных до '+config.distance+'% от цены · '+feed.shallow.join(', ')}>Неполная глубина · {feed.shallow.length}</span>}
      {!!feed?.missingPins.length&&<span>Вне каталога · {feed.missingPins.join(', ')}</span>}
      <span>От {config.minScore} баллов{config.perCoin?' · На монету '+config.perCoin:''}{config.makerFilter?' · ММ-фильтр':''}</span>
      <button onClick={onSettings}>{config.mode==='auto'?'Автопорог от '+fmt(config.floor):'От '+fmt(config.fixed)} · Настройки</button>
    </div>
    <div className="density-work">
      <aside className="density-board">
        <div className="density-filters"><div className="segment" role="group" aria-label="Сторона плотности">
          {(['all','bid','ask'] as const).map(s=><button key={s} aria-pressed={side===s} onClick={()=>{setSide(s);pick(undefined);}}>
            {{all:'Все',bid:'Покупка',ask:'Продажа'}[s]}</button>)}
        </div><button aria-pressed={onlyMarked} onClick={()=>{mark(!onlyMarked);pick(undefined);}}>Избранное</button></div>
        <div className="density-scroll">
          <div className="density-row density-columns"><span>Монета</span>
            {(Object.keys(sortKeys) as Sort[]).map(k=><button key={k} data-field={k} onClick={()=>setSort({key:k,asc:k===sort.key?!sort.asc:k==='distance'||k==='since'})}>
              {sortKeys[k]}{k===sort.key?(sort.asc?' ↑':' ↓'):''}</button>)}
          </div>
          {rows.map(l=><div key={l.id} className="density-entry" data-current={selected?.id===l.id}>
            <FavoriteButton id={l.instrument} onMark={onMark}/>
            <button className="density-row" aria-pressed={selected?.id===l.id} data-side={l.side}
              data-tooltip={l.demoted?'Снижен приоритет из-за повторных исчезновений у цены':l.refills?'Пополнений после сделок · '+l.refills:undefined}
              onClick={()=>pick({id:l.id,instrument:l.instrument})}>
              <b>{symbol(l.instrument).replace(/USDT$/,'')}</b>
              <span>{l.side==='bid'?'−':'+'}{l.distance.toFixed(2)}%</span>
              <strong>{l.refills?'↻ ':l.demoted?'↓ ':''}{fmt(l.amount)}</strong>
              <span>{age(feed!.asOf-l.since)}</span><span data-field="ratio">×{fmt(Math.round(l.ratio*10)/10)}</span>
              <b className="density-score" data-tooltip={breakdown(l)}>{l.score}</b>
            </button></div>)}
          {!rows.length&&<p className="density-empty">{empty}</p>}
          {lastGood&&lastGood.levels.some(matches)&&<section aria-label="Последние данные" className="density-empty">
            <strong>Данные на {new Date(lastGood.asOf).toLocaleTimeString('ru-RU')} · сигналы приостановлены</strong>
            {lastGood.levels.filter(matches).map(l=><div key={l.id}>{symbol(l.instrument)} · {l.side==='bid'?'Покупка':'Продажа'} · {l.price} · {fmt(l.amount)}</div>)}
          </section>}
        </div>
        {!!hidden.length&&<details className="density-roster density-hidden">
          <summary>Скрыто фильтрами · {hidden.length}</summary>
          <div>{hidden.map(l=><div key={l.id}>
            <b>{symbol(l.instrument).replace(/USDT$/,'')}</b>
            <span className={l.side==='bid'?'rise':'fall'}>{l.side==='bid'?'Покупка':'Продажа'} · {l.price}</span>
            <span>{fmt(l.amount)}</span><b>{l.score}</b><span>{reason(l)}</span>
          </div>)}</div>
        </details>}
        {!!feed?.selected.length&&<details className="density-roster">
          <summary>Под наблюдением · {feed.selected.length}</summary>
          <div>{feed.selected.map(s=><button key={s} aria-pressed={id==='binance:usdt-perp:'+s}
            onClick={()=>{const instrument='binance:usdt-perp:'+s;pick({instrument,id:rows.find(l=>l.instrument===instrument)?.id??''});}}>
            {s.replace(/USDT$/,'')}{!feed.ready.includes(s)?' …':''}</button>)}</div>
        </details>}
        <footer>{rows.length} ур. · Монет {ids.length} · Показ от {config.ageSec} с</footer>
      </aside>
      {id?<SelectedDensity.Provider value={selected?.id??'board'}>
        <article className="density-main">
          <header><CopyTicker symbol={symbol(id)}/>
            <button aria-pressed={multi} onClick={()=>setMulti(!multi)}>{multi?'Один график':'Несколько ТФ'}</button>
            <ChartOpenButtons id={id} onMark={onMark} onOpen={()=>open(false)} onOpenExpanded={()=>open(true)}/>
          </header>
          {!multi&&<Timeframes label="Таймфрейм плотностей" value={frame} onChange={setFrame}/>}
          <LiveChart cache={charts} id={id}>{chart=>multi?
            <InstrumentPlots key={id} id={id} chart={chart} target="watch" initialDepth={initialDepth} onOpen={(_,f)=>open(false,f)}/>:
            <ScreenerChart id={id} chart={chart} frame={frame} initialDepth={initialDepth} showSignalMarkers={false} withOi onExpand={()=>open(true)}/>}</LiveChart>
          {selected?<footer>
            <strong className={selected.side==='bid'?'rise':'fall'}>{selected.side==='bid'?'Покупка':'Продажа'} · {selected.price}</strong>
            <span data-tooltip={breakdown(selected)}>{selected.score} / 100</span>
            {selected.reach&&<span data-tooltip={'NATR 5м · '+(selected.reach.natr5m==null?'нет данных':selected.reach.natr5m.toFixed(3)+'%')+
              ' · Размах цены · '+selected.reach.rangePct.toFixed(3)+'%'}>Предел {selected.reach.maxDistance.toFixed(3)}%</span>}
            <span>Порог {fmt(selected.threshold)} USDT</span>
            <span>{selected.side==='bid'?'Продажи':'Покупки'} {fmt(selected.flow)}/мин</span>
            {!!selected.flow&&<span data-tooltip="Объём уровня в секундах встречных сделок. Время исполнения может отличаться.">Эквивалент {Math.round(selected.amount/selected.flow*60)} с</span>}
            {selected.count>1&&<span>В зоне {selected.count} цен</span>}
            {!!selected.refills&&<span>Пополнений {selected.refills}</span>}
            {selected.demoted&&<span>Снижен приоритет</span>}
          </footer>:<footer role="status">{excluded?'Уровень скрыт · '+reason(excluded)+' · '+excluded.score+' / 100':picked?.id?'Уровень больше не подтверждён. ':feed?.ready.includes(symbol(id))?'Стакан синхронизирован':'Ожидание стакана'} {rows.length>0&&<button onClick={()=>pick(undefined)}>К первому уровню</button>}</footer>}
        </article>
      </SelectedDensity.Provider>:<div className="density-empty"><button onClick={onSettings}>Настроить отбор монет</button></div>}
    </div>
  </section>;
}

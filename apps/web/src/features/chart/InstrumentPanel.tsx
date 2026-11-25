import {useEffect,useState} from 'react';
import type {Chart,Signal} from '../../../../../packages/contracts/src/wire.ts';
import {api,mutation} from '../../api.ts';
import {ruleLabels} from '../settings/Settings.tsx';
import {MarketChart} from './MarketChart.tsx';
import type {Coordinate,Drawing} from './annotations.ts';

export function InstrumentPanel({id,chart,signal,revision,csrf,onClose}:{id:string;chart:Chart|undefined;signal?:Signal;revision:number;csrf:string;onClose:()=>void}) {
  const [drawings,setDrawings]=useState<Drawing[]>([]);
  const [mode,setMode]=useState<'level'|'trend'|null>(null);
  const [pending,setPending]=useState<Coordinate|null>(null);
  const [price,setPrice]=useState('');
  const [context,setContext]=useState<Chart>();
  const [older,setOlder]=useState<Chart>();
  const [historical,setHistorical]=useState(Boolean(signal));
  const [error,setError]=useState('');
  const [summary,setSummary]=useState<Record<string,unknown>|null>(null);
  const [focus,setFocus]=useState(0);
  useEffect(()=>{
    let stopped=false;
    void api<Drawing[]>('drawings?instrumentId='+encodeURIComponent(id)).then(data=>{if(!stopped)setDrawings(data);}).catch(e=>setError(e.message));
    return ()=>{stopped=true;};
  },[id]);
  useEffect(()=>{
    if(!signal) return;
    let stopped=false;
    void api<{context:Chart['bars'];panels:Pick<Chart,'oi'|'liq'>;episode:Record<string,unknown>|null}>('signals/'+signal.id).then(data=>{
      if(stopped) return;
      setContext({instrumentId:id,bars:data.context,oi:data.panels.oi,liq:data.panels.liq,signals:[signal],status:'На момент события'});
      setSummary(data.episode);
    }).catch(e=>setError(e.message));
    return ()=>{stopped=true;};
  },[signal,id,revision]);

  const current=historical&&context?context:chart;
  const bars=[...new Map([...(historical?[]:older?.bars??[]),...current?.bars??[]].map(x=>[x.openAt,x])).values()].sort((a,b)=>a.openAt-b.openAt);
  async function add(value:Drawing['value']) {
    try{
      const saved=await api<Drawing>('drawings',mutation(csrf,'POST',{instrumentId:id,value}));
      setDrawings(ds=>[...ds,saved]);setMode(null);setPending(null);setPrice('');
    }catch(e){setError((e as Error).message);}
  }
  async function remove(d:Drawing) {
    try{
      await api('drawings/'+d.id,mutation(csrf,'DELETE',{expectedVersion:d.version}));
      setDrawings(ds=>ds.filter(x=>x.id!==d.id));
    }catch(e){setError((e as Error).message);}
  }
  async function loadOlder() {
    if(!bars.length) return;
    try{
      const data=await api<Chart>('chart?instrumentId='+encodeURIComponent(id)+'&before='+bars[0].openAt);
      if(!data.bars.length){setError('Более ранних свечей нет');return;}
      setOlder(prev=>({...data,bars:[...data.bars,...prev?.bars??[]],signals:[...data.signals,...prev?.signals??[]],
        oi:[...data.oi,...prev?.oi??[]],liq:[...data.liq,...prev?.liq??[]]}));
    }catch(e){setError((e as Error).message);}
  }
  const ticker=id.split(':')[2];
  const description=signal?.evidence;
  return <aside className="inspector" aria-label="График инструмента">
    <div className="inspector-head"><div><h2>{ticker}</h2><span>{id.startsWith('binance:')?'Binance':'Bybit'} · 3 мин · МСК</span></div>
      <button onClick={onClose}>Закрыть</button></div>
    {signal&&<div className="inspector-signal"><strong>{ruleLabels[signal.ruleId]}</strong><span>Версия {signal.settingsVersion} · За 24 ч {signal.count24h}</span>
      {signal.previousAt!==null&&<time>Предыдущий сигнал {new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'}).format(signal.previousAt)}</time>}
      {description&&<dl>{Object.entries(description).filter(([key])=>['turnover','base','multiple','percent','deltaUsdt','long','short','total','price','reference','oiPercent','rangePercent'].includes(key))
        .map(([key,v])=><div key={key}><dt>{({turnover:'Оборот, USDT',base:'Фон, USDT',multiple:'Оборот к фону',percent:'Изменение, %',
          deltaUsdt:'Прирост, USDT',long:'Лонги, USDT',short:'Шорты, USDT',total:'Сумма, USDT',price:'Цена',reference:'Опорное значение',
          oiPercent:'Доля или изменение OI, %',rangePercent:'Размах, %'} as Record<string,string>)[key]}</dt><dd>{String(v)}</dd></div>)}</dl>}
      {summary&&<p>Пик {String(summary.peak)} · {summary.closedAt===null?'Эпизод открыт':summary.reason==='pullback'?'Закрыт по откату':'Закрыт по времени'}</p>}
    </div>}
    <div className="inspector-actions">
      {signal&&<><button aria-pressed={historical} onClick={()=>setHistorical(true)}>На момент события</button><button aria-pressed={!historical} onClick={()=>setHistorical(false)}>Сейчас</button></>}
      {!historical&&<button onClick={()=>void loadOlder()}>Ранее</button>}<button onClick={()=>{setHistorical(false);setFocus(x=>x+1);}}>К текущей свече</button>
      <button aria-pressed={mode==='level'} onClick={()=>{setMode(mode==='level'?null:'level');setPending(null);}}>Уровень</button>
      <button aria-pressed={mode==='trend'} onClick={()=>{setMode(mode==='trend'?null:'trend');setPending(null);}}>Трендовая линия</button>
    </div>
    {mode==='level'&&<form className="inspector-actions" onSubmit={e=>{e.preventDefault();void add({kind:'level',price});}}>
      <label>Цена уровня <input aria-label="Цена уровня" required value={price} onChange={e=>setPrice(e.target.value)} inputMode="decimal"/></label>
      <button type="submit">Сохранить уровень</button><span>Или выбери цену на графике</span>
    </form>}
    {mode==='trend'&&<p className="chart-help">{pending?'Выбери вторую точку линии':'Выбери первую точку на графике'}</p>}
    <MarketChart bars={bars} signals={[...current?.signals??[],...older?.signals??[]]} drawings={drawings} focus={focus} expanded
      oi={[...older?.oi??[],...current?.oi??[]]} liq={[...older?.liq??[],...current?.liq??[]]}
      onPoint={mode?(coord=>{
        if(mode==='level') void add({kind:'level',price:coord.price});
        else if(!pending) setPending(coord);
        else if(pending.time!==coord.time) void add({kind:'trend',from:pending,to:coord});
      }):undefined}/>
    <div className="panel-legend"><span>Объём · USDT</span><span>OI · базовый актив {current?.oi.length?'':'· нет замеров'}</span>
      <span>Ликвидации · USDT {id.startsWith('binance:')?'· крупнейший снимок за секунду':'· цена банкротства'}</span></div>
    {current?.gaps?.length ? <details className="chart-help"><summary>Пробелы в данных · {current.gaps.length}</summary>
      <ul>{current.gaps.map(gap=><li key={gap.startAt+':'+gap.endAt}>
        {new Date(gap.startAt).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow'})}–{new Date(gap.endAt).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow'})} МСК · {gap.reason}
      </li>)}</ul>
    </details>:null}
    {drawings.length>0&&<div className="drawings">{drawings.map(draw=><button key={draw.id} onClick={()=>void remove(draw)} title="Удалить с графика">
      {draw.value.kind==='level'?'Уровень '+draw.value.price:'Линия '+draw.value.from.price+' → '+draw.value.to.price} <span aria-hidden="true">×</span></button>)}</div>}
    {error&&<p role="alert" className="error">{error}</p>}
  </aside>;
}

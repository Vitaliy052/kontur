import {useState} from 'react';
import {profile} from '../../../../../packages/contracts/src/profile.ts';
import type {RuleId,SettingsVersion,Settings as Model} from '../../../../../packages/contracts/src/settings.ts';
import {api,mutation} from '../../api.ts';
import {DrawingHotkeySettings} from '../chart/DrawingTools.tsx';

export const ruleLabels:Record<RuleId,string>={volume:'Всплеск объёма',price_fast:'Быстрый рост',price_slow:'Медленный рост',drop_fast:'Быстрое падение',
  drop_slow:'Медленное падение',oi:'Рост OI',liq:'Ликвидации',pump:'Памп'};
const fields:Record<string,string>={
  cooldownSec:'Пауза повтора, с',windowSec:'Окно, с',referenceAgeSec:'Макс. возраст опоры, с',percent:'Порог движения, %',
  minimum:'Минимум, USDT',multiplier:'Множитель',method:'База',bars:'Предыдущие полные свечи',maxAgeSec:'Макс. возраст OI и цены, с',
  basisSec:'История фона, с',oiPercent:'Порог относительно OI, %',rangeSec:'Окно размаха, с',rangePercent:'Размах, %',
  volumeMultiplier:'Порог объёма, ×',recheckSec:'Пауза доп. запроса, с',trackingSec:'Сопровождение, с',retracePercent:'Откат, %',
};
const hints:Record<RuleId,string>={
  volume:'Оборот текущей 3-минутной свечи сравнивается с абсолютным минимумом и фоном предыдущих полных свечей.',
  price_fast:'Цена сравнивается с последней наблюдаемой точкой на начало окна.',
  price_slow:'Цена сравнивается с последней наблюдаемой точкой на начало окна.',
  drop_fast:'Введите величину падения положительным числом.',
  drop_slow:'Введите величину падения положительным числом.',
  oi:'Нулевой множитель отключает проверку исторического фона.',
  liq:'Нулевой порог доли OI или размаха отключает эту проверку.',
  pump:'Для начала эпизода одновременно нужны рост цены, оборот и прирост открытого интереса.',
};
export function Settings({initial,csrf,onSaved}:{initial:SettingsVersion;csrf:string;onSaved:(version:SettingsVersion)=>void}) {
  const [version,setVersion]=useState(initial.version);
  const [value,setValue]=useState<Model>(()=>structuredClone(initial.value));
  const [exceptions,setExceptions]=useState(initial.value.exceptions.join(', '));
  const [message,setMessage]=useState('');
  const [working,setWorking]=useState(false);
  const update=<K extends keyof Model>(key:K,next:Model[K])=>setValue(prev=>({...prev,[key]:next}));
  async function save() {
    setWorking(true);setMessage('');
    try{
      const next=await api<SettingsVersion>('settings',mutation(csrf,'PUT',{expectedVersion:version,
        value:{...value,exceptions:exceptions.toUpperCase().split(/[\s,]+/).filter(Boolean)}}));
      setVersion(next.version);setValue(next.value);onSaved(next);setMessage('Сохранена версия '+next.version);
    }catch(e){setMessage((e as Error).message);}
    finally{setWorking(false);}
  }
  return <form className="settings" onSubmit={event=>{event.preventDefault();void save();}}>
    <section className="settings-block">
      <div className="section-title"><h2>Рынок и графики</h2><span>Версия {version}</span></div>
      <div className="fields">
        <label>Минимум оборота 24 ч, USDT<input required value={value.turnover24h} onChange={e=>update('turnover24h',e.target.value)} inputMode="decimal"/></label>
        <label>Потолок цены, USDT<input value={value.priceCap??''} placeholder="Без потолка" onChange={e=>update('priceCap',e.target.value||null)} inputMode="decimal"/></label>
        <label>Исключения по цене<input value={exceptions} onChange={e=>setExceptions(e.target.value)}/></label>
        <label>Глубина графика, свечи<input required type="number" min="20" max="500" value={value.chartDepth} onChange={e=>update('chartDepth',+e.target.value)}/></label>
      </div>
      <div className="choices">{(['binance','bybit'] as const).map(exchange=><label key={exchange}><input type="checkbox" checked={value.exchanges.includes(exchange)}
        onChange={e=>update('exchanges',e.target.checked?[...value.exchanges,exchange]:value.exchanges.filter(x=>x!==exchange))}/>{exchange==='binance'?'Binance':'Bybit'}</label>)}</div>
    </section>
    <DrawingHotkeySettings/>
    {(Object.keys(ruleLabels) as RuleId[]).map(rule=><section className="settings-block" key={rule}>
      <div className="section-title"><h2>{ruleLabels[rule]}</h2><label><input type="checkbox" checked={value[rule].enabled}
        onChange={e=>update(rule,{...value[rule],enabled:e.target.checked})}/> Включено</label></div>
      <p>{hints[rule]}</p>
      <div className="fields">{Object.entries(value[rule]).filter(([key])=>key!=='enabled').map(([key,current])=><label key={key}>{key==='oiPercent'&&rule==='pump'?'Рост OI, %':fields[key]??key}
        {key==='method'?<select value={String(current)} onChange={e=>update('volume',{...value.volume,method:e.target.value==='mean'?'mean':'median'})}>
          <option value="median">Медиана</option><option value="mean">Среднее</option></select>:
          <input required type={typeof current==='number'?'number':'text'} min="0" inputMode={typeof current==='number'?'numeric':'decimal'}
            value={String(current)} onChange={e=>update(rule,{...value[rule],[key]:typeof current==='number'?Number(e.target.value):e.target.value})}/>}
      </label>)}</div>
    </section>)}
    <div className="settings-actions">
      <button type="submit" className="primary" disabled={working}>Сохранить настройки</button>
      <button type="button" onClick={()=>{setValue(structuredClone(profile));setExceptions(profile.exceptions.join(', '));setMessage('Стартовый профиль загружен в черновик');}}>Стартовый профиль</button>
      <button type="button" onClick={()=>void api<SettingsVersion>('settings').then(next=>{setVersion(next.version);setValue(next.value);
        setExceptions(next.value.exceptions.join(', '));setMessage('Загружена версия '+next.version);}).catch(e=>setMessage(e.message))}>Обновить из БД</button>
      {message&&<span role="status">{message}</span>}
    </div>
  </form>;
}

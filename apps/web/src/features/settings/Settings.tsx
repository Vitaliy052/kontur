import {useState} from 'react';
import type {ReactNode} from 'react';
import {profile,screenerChartDepth,watchlistChartDepth} from '../../../../../packages/contracts/src/profile.ts';
import type {Exchange} from '../../../../../packages/contracts/src/market.ts';
import type {MarketFilters,RuleId,SettingsVersion,Settings as Model} from '../../../../../packages/contracts/src/settings.ts';
import {api,mutation} from '../../api.ts';
import {ChartHotkeySettings} from '../chart/DrawingTools.tsx';
import {SignalAlertSettings} from '../screener/SignalAlerts.tsx';
import type {SignalAlerts} from '../screener/SignalAlerts.tsx';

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
const exchanges=[['binance','Binance'],['bybit','Bybit']] as const;
const categories=[
  ['signals','Сигналы','Видимость сигналов и условия срабатывания'],
  ['alerts','Уведомления','Звук и подсветка карточек'],
  ['exchanges','Биржи','Биржи на карточках и отбор инструментов'],
  ['charts','Графики скринера','Свечи, закрепления и пауза'],
  ['watchlist','Список наблюдения','Глубина истории на графиках'],
  ['hotkeys','Горячие клавиши','Рисование, масштаб и метки сигналов'],
] as const;
type Category=typeof categories[number][0];
type MarketDraft=Omit<MarketFilters,'exceptions'>&{exceptions:string};

function marketDrafts(value:Model):Record<Exchange,MarketDraft> {
  function draft(exchange:Exchange) {
    const {turnover24h,priceCap,exceptions}=value.marketFilters?.[exchange]??value;
    return {turnover24h,priceCap,exceptions:exceptions.join(', ')};
  }
  return {binance:draft('binance'),bybit:draft('bybit')};
}

const parseMarket=(draft:MarketDraft):MarketFilters=>({...draft,exceptions:draft.exceptions.toUpperCase().split(/[\s,]+/).filter(Boolean)});

export function Settings({initial,csrf,onSaved,signalAlerts,hiddenRules,onToggleRule,exchangeSelection,chartControls}:{
  initial:SettingsVersion;csrf:string;onSaved:(version:SettingsVersion)=>void;signalAlerts:SignalAlerts;
  hiddenRules:ReadonlySet<RuleId>;onToggleRule:(rule:RuleId)=>void;exchangeSelection:ReactNode;chartControls:ReactNode;
}) {
  const [version,setVersion]=useState(initial.version);
  const [value,setValue]=useState<Model>(()=>structuredClone(initial.value));
  const [markets,setMarkets]=useState(()=>marketDrafts(initial.value));
  const [cardDepth,setCardDepth]=useState(String(initial.value.screenerChartDepth??screenerChartDepth.initial));
  const [watchlistDepth,setWatchlistDepth]=useState(String(initial.value.watchlistChartDepth??watchlistChartDepth.initial));
  const [message,setMessage]=useState('');
  const [working,setWorking]=useState(false);
  const [category,setCategory]=useState<Category>();
  const update=<K extends keyof Model>(key:K,next:Model[K])=>setValue(prev=>({...prev,[key]:next}));
  const updateMarket=(exchange:Exchange,patch:Partial<MarketDraft>)=>setMarkets(prev=>({...prev,[exchange]:{...prev[exchange],...patch}}));
  async function save() {
    setWorking(true);setMessage('');
    try{
      const next=await api<SettingsVersion>('settings',mutation(csrf,'PUT',{expectedVersion:version,
        value:{...value,screenerChartDepth:Number(cardDepth),watchlistChartDepth:Number(watchlistDepth),
          marketFilters:{binance:parseMarket(markets.binance),bybit:parseMarket(markets.bybit)}}}));
      setVersion(next.version);setValue(next.value);setMarkets(marketDrafts(next.value));
      setCardDepth(String(next.value.screenerChartDepth??screenerChartDepth.initial));
      setWatchlistDepth(String(next.value.watchlistChartDepth??watchlistChartDepth.initial));
      onSaved(next);setMessage('Сохранена версия '+next.version);
    }catch(e){setMessage((e as Error).message);}
    finally{setWorking(false);}
  }
  const editable=category&&category!=='alerts'&&category!=='hotkeys';
  return <>
    <nav className={category?'settings-nav':'settings-catalog'} aria-label="Разделы настроек">
      {category&&<button type="button" className="settings-back" onClick={()=>setCategory(undefined)}>‹ Все разделы</button>}
      {categories.map(([id,label,description])=><button type="button" key={id} aria-label={label}
        aria-pressed={category?id===category:undefined} aria-describedby={category?undefined:'settings-about-'+id}
        onClick={()=>setCategory(id)}><strong>{label}</strong>
        {!category&&<span id={'settings-about-'+id}>{description}</span>}
      </button>)}
    </nav>
    {category&&<form className="settings" onSubmit={event=>{event.preventDefault();if(editable)void save();}}>
    {category==='exchanges'&&<section className="settings-block">
      <div className="section-title"><h2>Бессрочные контракты USDT</h2><span>Версия {version}</span></div>
      {exchangeSelection}
      <h3>Отбор инструментов</h3>
      <div className="market-settings">{exchanges.map(([exchange,label])=>{
        const market=markets[exchange];
        return <fieldset key={exchange}>
          <legend>{label}</legend>
          <label className="market-settings-toggle"><input type="checkbox" checked={value.exchanges.includes(exchange)}
            onChange={e=>update('exchanges',e.target.checked?[...value.exchanges,exchange]:value.exchanges.filter(x=>x!==exchange))}/> Включено</label>
          <div className="fields">
            <label>Минимум оборота 24 ч, USDT<input required value={market.turnover24h} inputMode="decimal"
              onChange={e=>updateMarket(exchange,{turnover24h:e.target.value})}/></label>
            <label>Потолок цены, USDT<input value={market.priceCap??''} placeholder="Без потолка" inputMode="decimal"
              onChange={e=>updateMarket(exchange,{priceCap:e.target.value||null})}/></label>
            <label>Исключения по цене<input value={market.exceptions}
              onChange={e=>updateMarket(exchange,{exceptions:e.target.value})}/></label>
          </div>
        </fieldset>;
      })}</div>
    </section>}
    {category==='charts'&&<section className="settings-block">
      <h2>Графики скринера</h2>
      <div className="fields"><label>Свечей при открытии карточки
        <input required type="number" min={screenerChartDepth.min} max={screenerChartDepth.max} value={cardDepth}
          onChange={event=>setCardDepth(event.target.value)}/>
      </label></div>
      {chartControls}
    </section>}
    {category==='watchlist'&&<section className="settings-block">
      <h2>Список наблюдения</h2>
      <div className="fields"><label>Свечей при открытии графика
        <input required type="number" min={watchlistChartDepth.min} max={watchlistChartDepth.max} value={watchlistDepth}
          onChange={event=>setWatchlistDepth(event.target.value)}/>
      </label></div>
    </section>}
    {category==='alerts'&&<SignalAlertSettings alerts={signalAlerts}/>}
    {category==='hotkeys'&&<ChartHotkeySettings/>}
    {category==='signals'&&<><section className="settings-block">
      <h2>Показывать в скринере</h2>
      <div className="signal-filters" role="group" aria-label="Сигналы скринера">
        {(Object.keys(ruleLabels) as RuleId[]).map(rule=><button key={rule} type="button" aria-pressed={!hiddenRules.has(rule)}
          onClick={()=>onToggleRule(rule)}>{ruleLabels[rule]}</button>)}
      </div>
      <p>Видимость меняется сразу. Чтобы включить или отключить расчёт сигнала, настройте правило ниже и сохраните.</p>
    </section>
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
    </section>)}</>}
    {editable&&<div className="settings-actions">
      <button type="submit" className="primary" disabled={working}>Сохранить настройки</button>
      <button type="button" onClick={()=>{setValue(structuredClone(profile));setMarkets(marketDrafts(profile));
        setCardDepth(String(screenerChartDepth.initial));setWatchlistDepth(String(watchlistChartDepth.initial));
        setMessage('Стартовый профиль загружен в черновик');}}>Стартовый профиль</button>
      <button type="button" onClick={()=>void api<SettingsVersion>('settings').then(next=>{setVersion(next.version);setValue(next.value);
        setCardDepth(String(next.value.screenerChartDepth??screenerChartDepth.initial));
        setWatchlistDepth(String(next.value.watchlistChartDepth??watchlistChartDepth.initial));
        setMarkets(marketDrafts(next.value));setMessage('Загружена версия '+next.version);}).catch(e=>setMessage(e.message))}>Обновить из БД</button>
      {message&&<span role="status">{message}</span>}
    </div>}
  </form>}
  </>;
}

import {exchanges,exchangeNames} from '../../../../../packages/contracts/src/exchanges.ts';
import {useEffect,useRef,useState} from 'react';
import {BtcGuardSettings} from '../screener/BtcGuard.tsx';
import type {ReactNode} from 'react';
import {profile,chartWindowDepth,visibleChartDepth} from '../../../../../packages/contracts/src/profile.ts';
import type {Exchange} from '../../../../../packages/contracts/src/market.ts';
import type {MarketFilters,RuleId,SettingsVersion,Settings as Model} from '../../../../../packages/contracts/src/settings.ts';
import {api,mutation} from '../../api.ts';
import {ChartNetworkSettings} from './ChartNetworkSettings.tsx';
import {densityDefaults,densitySchema} from '../../../../../packages/contracts/src/density.ts';
import {DensitySettings} from './DensitySettings.tsx';
import {FormationSettings} from './FormationSettings.tsx';
import {useVatagaAvailable,VatagaSettings} from '../chart/Vataga.tsx';
import {ChartHotkeySettings} from '../chart/DrawingTools.tsx';
import {FormationDepthFields} from '../chart/Layouts.tsx';
import {PriceAlertSettings} from '../price-alerts/PriceAlerts.tsx';
import {SignalAlertSettings} from '../screener/SignalAlerts.tsx';
import type {SignalAlerts} from '../screener/SignalAlerts.tsx';
import {ListingManagement} from '../listings/ListingManagement.tsx';
import {AppearanceSettings} from '../../theme.tsx';

export const ruleLabels:Record<RuleId,string>={volume:'Всплеск объёма',price_fast:'Быстрый рост',price_slow:'Медленный рост',drop_fast:'Быстрое падение',
  drop_slow:'Медленное падение',oi:'Рост OI',liq:'Ликвидации',pump:'Памп'};
const browserOnly=import.meta.env?.MODE==='browser';
const rules=(Object.keys(ruleLabels) as RuleId[]).filter(rule=>!browserOnly||/^(price|drop)_/.test(rule));
const fields:Record<string,string>={
  cooldownSec:'Пауза повтора, с',windowSec:'Окно, с',referenceAgeSec:'Макс. возраст опоры, с',percent:'Порог движения, %',
  minimum:'Минимум, USDT',multiplier:'Множитель',method:'База',bars:'Предыдущие полные свечи',maxAgeSec:'Макс. возраст OI и цены, с',
  basisSec:'История фона, с',oiPercent:'Порог относительно OI, %',rangeSec:'Окно размаха, с',rangePercent:'Размах, %',
  volumeMultiplier:'Порог объёма, ×',trackingSec:'Сопровождение, с',retracePercent:'Откат, %',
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
function byExchange<T>(get:(exchange:Exchange)=>T) {
  return Object.fromEntries(exchanges.map(id=>[id,get(id)])) as Record<Exchange,T>;
}
const categories=[
  ['appearance','Оформление','Палитра интерфейса и графиков'],
  ['signals','Сигналы','Видимость сигналов и условия срабатывания'],
  ['alerts','Уведомления','Звук и подсветка карточек'],
  ['exchanges','Биржи','Биржи на карточках и отбор инструментов'],
  ['vataga','Линковка','Биржа для Vataga.terminal'],
  ['charts','Графики','Сетки, свечи и инструменты'],
  ['density','Плотности','Стаканы Binance, отбор и оповещения'],
  ['formations','Формации','Тренды, наклонные и оборот'],
  ['hotkeys','Горячие клавиши','Рисование, масштаб и метки сигналов'],
  ['listings','Листинги','Ручной ввод и проверка анонсов'],
  ['account','Account','Управление сеансом'],
] as const;
type Category=typeof categories[number][0];
type MarketDraft=Omit<MarketFilters,'exceptions'>&{exceptions:string};

function marketDrafts(value:Model):Record<Exchange,MarketDraft> {
  function draft(exchange:Exchange) {
    const {turnover24h,priceCap,exceptions}=value.marketFilters?.[exchange]??value;
    return {turnover24h,priceCap,exceptions:exceptions.join(', ')};
  }
  return byExchange(draft);
}

const parseMarket=(draft:MarketDraft):MarketFilters=>({...draft,exceptions:draft.exceptions.toUpperCase().split(/[\s,]+/).filter(Boolean)});

type SettingsFormProps={
  initial:SettingsVersion;csrf:string;onListingsChanged:()=>void;onSaved:(version:SettingsVersion)=>void;signalAlerts:SignalAlerts;
  hiddenRules:ReadonlySet<RuleId>;onToggleRule:(rule:RuleId)=>void;exchangeSelection:ReactNode;chartControls:ReactNode;
};

export function Settings({startDensity,startFormations,onClose,onLogout,initial,children,...form}:Omit<SettingsFormProps,'initial'>&{
  startDensity?:boolean;startFormations?:boolean;initial?:SettingsVersion;onClose:()=>void;onLogout:(everywhere:boolean)=>Promise<void>;children?:ReactNode;
}) {
  const [category,setCategory]=useState<Category>(startDensity?'density':startFormations?'formations':'appearance');
  const vataga=useVatagaAvailable();
  const [signingOut,setSigningOut]=useState<'here'|'all'|null>(null);
  const [logoutError,setLogoutError]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const close=useRef<HTMLButtonElement>(null);
  const panel=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const node=dialog.current!;
    close.current?.setAttribute('autofocus','');
    node.showModal();
    return ()=>node.close();
  },[]);
  function dismiss(){
    dialog.current?.close();
    onClose();
  }
  async function signOut(scope:'here'|'all'){
    setSigningOut(scope);setLogoutError('');
    try{await onLogout(scope==='all');}
    catch(error){setLogoutError((error as Error).message);}
    finally{setSigningOut(null);}
  }
  return <dialog ref={dialog} className="settings-dialog" aria-labelledby="settings-title"
    onCancel={event=>{event.preventDefault();dismiss();}}>
    <header className="settings-dialog-header">
      <h2 id="settings-title">Настройки</h2>
      <button ref={close} type="button" onClick={dismiss}>Закрыть</button>
    </header>
    <div className="settings-dialog-layout">
      <nav className="settings-nav" aria-label="Разделы настроек">
        {categories.filter(([id])=>id==='vataga'?vataga:!browserOnly||(id!=='account'&&id!=='listings'&&id!=='formations'&&id!=='density')).map(([id,label,description])=><button type="button" key={id} aria-label={label}
          aria-pressed={id===category} onClick={()=>{
            if(id!==category)panel.current?.scrollTo(0,0);
            setCategory(id);
          }}>
          <strong>{label}</strong><span>{description}</span>
        </button>)}
      </nav>
      <div className="settings-dialog-panel" ref={panel}>
        {category==='account'?<section className="settings-block settings-account">
          <div className="section-title"><h2>Account</h2><span>Владелец</span></div>
          <div className="settings-session">
            <div><h3>Текущий сеанс</h3><p>После выхода скринер запросит пароль при следующем входе.</p></div>
            <button type="button" className="settings-logout" disabled={!!signingOut} onClick={()=>void signOut('here')}>
              {signingOut==='here'?'Выход…':'Выйти'}
            </button>
          </div>
          <div className="settings-session">
            <div><h3>Все устройства</h3><p>Завершить все сеансы, включая текущий.</p></div>
            <button type="button" className="settings-logout" disabled={!!signingOut} onClick={()=>void signOut('all')}>
              {signingOut==='all'?'Выход…':'Выйти везде'}
            </button>
          </div>
          {logoutError&&<p role="alert" className="error">{logoutError}</p>}
        </section>:!initial&&<p role="status">Загружаю настройки…</p>}
        {initial&&<SettingsForm initial={initial} category={category} {...form}/>}
      </div>
    </div>
    {children}
  </dialog>;
}

function SettingsForm({initial,csrf,onListingsChanged,onSaved,signalAlerts,hiddenRules,onToggleRule,exchangeSelection,chartControls,category}:SettingsFormProps&{
  category:Category;
}) {
  const [version,setVersion]=useState(initial.version);
  const [value,setValue]=useState<Model>(()=>structuredClone(initial.value));
  const [markets,setMarkets]=useState(()=>marketDrafts(initial.value));
  const [depth,setDepth]=useState(String(visibleChartDepth(initial.value)));
  const [message,setMessage]=useState('');
  const [working,setWorking]=useState(false);
  const update=<K extends keyof Model>(key:K,next:Model[K])=>setValue(prev=>({...prev,[key]:next}));
  const updateMarket=(exchange:Exchange,patch:Partial<MarketDraft>)=>setMarkets(prev=>({...prev,[exchange]:{...prev[exchange],...patch}}));
  async function save() {
    const validation=value.density&&densitySchema.safeParse(value.density);
    if(value.density&&validation&&!validation.success){
      if(validation.error.issues.some(i=>i.code==='custom'&&i.path[0]==='strengthWeight')){
        setMessage('Укажите хотя бы один положительный вес качества');return;
      }
      setMessage(value.density.pins.length>value.density.limit?'Закреплено больше монет, чем разрешает лимит':'Проверьте параметры плотностей и тикеры Binance');return;
    }
    const count=Number(depth);
    if(!Number.isInteger(count)||count<chartWindowDepth.min||count>chartWindowDepth.max) {
      setMessage(`Введите количество свечей от ${chartWindowDepth.min} до ${chartWindowDepth.max}`);
      return;
    }
    setWorking(true);setMessage('');
    try{
      const next=await api<SettingsVersion>('settings',mutation(csrf,'PUT',{expectedVersion:version,
        // Keep both fields in step so earlier clients read the same choice.
        value:{...value,screenerChartDepth:count,watchlistChartDepth:count,
          marketFilters:byExchange(id=>parseMarket(markets[id]))}}));
      setVersion(next.version);setValue(next.value);setMarkets(marketDrafts(next.value));
      setDepth(String(visibleChartDepth(next.value)));
      onSaved(next);setMessage('Сохранена версия '+next.version);
    }catch(e){setMessage((e as Error).message);}
    finally{setWorking(false);}
  }
  if(category==='formations')return <FormationSettings/>;
  if(category==='vataga')return <VatagaSettings/>;
  if(category==='listings')return <ListingManagement csrf={csrf} onChanged={onListingsChanged}/>;
  const editable=category!=='alerts'&&category!=='hotkeys'&&category!=='appearance'&&category!=='account';
  return category==='account'?null:<form className="settings" onSubmit={event=>{event.preventDefault();if(editable)void save();}}>
    {category==='density'&&<DensitySettings value={value.density??densityDefaults} change={c=>{setMessage('');update('density',c);}}/>}
    {category==='appearance'&&<AppearanceSettings/>}
    {category==='exchanges'&&<section className="settings-block">
      <div className="section-title"><h2>Бессрочные контракты USDT</h2><span>Версия {version}</span></div>
      {exchangeSelection}
      <h3>Отбор инструментов</h3>
      <div className="market-settings">{exchanges.map(exchange=>{
        const market=markets[exchange];
        return <fieldset key={exchange}>
          <legend>{exchangeNames[exchange]}</legend>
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
      <h2>Количество свечей</h2>
      <div className="fields"><label>На всех графиках
        <input required type="number" min={chartWindowDepth.min} max={chartWindowDepth.max} value={depth}
          onChange={event=>setDepth(event.target.value)}/>
      </label>{!browserOnly&&<FormationDepthFields/>}</div>
      {!browserOnly&&<p>Для формаций укажите от {chartWindowDepth.min} до {chartWindowDepth.max} свечей или оставьте поле пустым, чтобы видеть формацию целиком. Оба значения сохраняются сразу в этом браузере.</p>}
      {!browserOnly&&<ChartNetworkSettings csrf={csrf}/>}
      {chartControls}
      <p className="chart-attribution">
        <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">TradingView Lightweight Charts™</a>
        <br/>Copyright (с) 2025 TradingView, Inc. · <a href="/lightweight-charts-license.txt" target="_blank" rel="noopener noreferrer">Apache 2.0</a>
      </p>
    </section>}
    {category==='alerts'&&<><SignalAlertSettings alerts={signalAlerts}/>{!browserOnly&&<PriceAlertSettings/>}</>}
    {category==='hotkeys'&&<ChartHotkeySettings/>}
    {category==='signals'&&<>{browserOnly?<p>В браузере отслеживаются изменения цены, пока вкладка видна. При перезагрузке отсчёт начинается заново.</p>:<BtcGuardSettings value={value.btcGuard} onChange={next=>update('btcGuard',next)}/>}<section className="settings-block">
      <h2>Показывать в скринере</h2>
      <div className="signal-filters" role="group" aria-label="Сигналы скринера">
        {rules.map(rule=><button key={rule} type="button" aria-pressed={!hiddenRules.has(rule)}
          onClick={()=>onToggleRule(rule)}>{ruleLabels[rule]}</button>)}
      </div>
      <p>Видимость меняется сразу. Чтобы включить или отключить расчёт сигнала, настройте правило ниже и сохраните.</p>
    </section>
    {rules.map(rule=><section className="settings-block" key={rule}>
      <div className="section-title"><h2>{ruleLabels[rule]}</h2><label><input type="checkbox" checked={value[rule].enabled}
        onChange={e=>update(rule,{...value[rule],enabled:e.target.checked})}/> Включено</label></div>
      <p>{hints[rule]}</p>
      <div className="fields">{Object.entries(value[rule]).filter(([key])=>key!=='enabled').map(([key,current])=><label key={key}>{key==='oiPercent'&&rule==='pump'?'Рост OI, %':fields[key]??key}
        {key==='method'?<select value={String(current)} onChange={e=>update(rule,{...value[rule],[key]:e.target.value==='mean'?'mean':'median'})}>
          <option value="median">Медиана</option><option value="mean">Среднее</option></select>:
          <input required type={typeof current==='number'?'number':'text'} min="0" inputMode={typeof current==='number'?'numeric':'decimal'}
            value={String(current)} onChange={e=>update(rule,{...value[rule],[key]:typeof current==='number'?Number(e.target.value):e.target.value})}/>}
      </label>)}</div>
    </section>)}</>}
    {editable&&<div className="settings-actions">
      <button type="submit" className="primary" disabled={working}>Сохранить настройки</button>
      {category!=='density'&&<button type="button" disabled={working} onClick={()=>{
        if(!window.confirm('Заменить черновик стартовым профилем? Несохранённые изменения будут потеряны.'))return;
        setValue(structuredClone(profile));setMarkets(marketDrafts(profile));
        setDepth(String(chartWindowDepth.initial));
        setMessage('Стартовый профиль загружен в черновик');}}>Стартовый профиль</button>}
      {!browserOnly&&<button type="button" disabled={working} onClick={()=>{
        if(!window.confirm('Загрузить настройки из базы данных? Несохранённые изменения будут потеряны.'))return;
        setWorking(true);
        void api<SettingsVersion>('settings').then(next=>{setVersion(next.version);setValue(next.value);
        setDepth(String(visibleChartDepth(next.value)));
        setMarkets(marketDrafts(next.value));setMessage('Загружена версия '+next.version);}).catch(e=>setMessage(e.message))
          .finally(()=>setWorking(false));
      }}>Обновить из БД</button>}
      {message&&<span role="status">{message}</span>}
    </div>}
  </form>;
}

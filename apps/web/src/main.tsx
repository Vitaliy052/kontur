import {lazy,Suspense} from 'react';
import {LayoutSettings} from './features/chart/Layouts.tsx';
import {Sessions} from './features/sessions/Sessions.tsx';
const Playbook=lazy(()=>import('./features/playbook/Playbook.tsx'));
import {withTimeout} from './request-signal.ts';
import {exchangeName,exchangeNames,exchanges} from '../../../packages/contracts/src/exchanges.ts';
import {LiveChart} from './features/chart/LiveChart.tsx';
import {createChartCache} from './features/chart/chart-cache.ts';
import {storage} from './storage.ts';
import {parseServerMessage} from './server-message.ts';
import {whileVisible} from './visible-effect.ts';
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {FormEvent} from 'react';
import {createRoot} from 'react-dom/client';
import type {Bootstrap,Chart,Signal} from '../../../packages/contracts/src/wire.ts';
import type {PriceAlertEvent} from '../../../packages/contracts/src/price-alerts.ts';
import type {Bar,Instrument} from '../../../packages/contracts/src/market.ts';
import {normalizeSymbolQuery} from '../../../packages/contracts/src/symbols.ts';
import {visibleChartDepth} from '../../../packages/contracts/src/profile.ts';
import type {RuleId,Workspace} from '../../../packages/contracts/src/settings.ts';
import {ScreenerChart} from './features/chart/ScreenerChart.tsx';
import {Watchlist} from './features/watchlist/Watchlist.tsx';
import {mergeChartOi} from './features/chart/chart-data.ts';
import {Timeframes} from './features/chart/Timeframes.tsx';
import {ChartZoomButton,useSharedChartZoom} from './features/chart/SharedZoom.tsx';
import {chartFrames} from '../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../packages/contracts/src/time.ts';
import {InstrumentPanel} from './features/chart/InstrumentPanel.tsx';
import {ExpandedInstrument} from './features/chart/ExpandedInstrument.tsx';
import {ChartOpenButtons} from './features/chart/ChartOpenButtons.tsx';
import {VatagaProvider} from './features/chart/Vataga.tsx';
import {DrawingProvider,useChartShortcut} from './features/chart/DrawingTools.tsx';
import {ChartFeedContext} from './features/chart/use-chart-fallback.tsx';
import {ChartScreenActive} from './features/chart/chart-loading.ts';
import {clearRecentCharts} from './features/chart/recent-chart.ts';
import {ruleLabels as labels,Settings} from './features/settings/Settings.tsx';
import {visibleOrder,visibleSignals} from './features/screener/order.ts';
import {CardMetrics} from './features/screener/CardMetrics.tsx';
import {SignalCardHeader} from './features/screener/SignalCardHeader.tsx';
import {SignalAlertRing,SignalNotifications,useSignalAlerts} from './features/screener/SignalAlerts.tsx';
import {Listings} from './features/listings/Listings.tsx';
import {MarketGrid} from './features/market-grid/MarketGrid.tsx';
import {DensityCount,DensityNotifications} from './features/density/DensityAlerts.tsx';
import {DensityProvider} from './features/density/feed.tsx';
import {DensityBoard} from './features/density/DensityBoard.tsx';
import {FormationGrid} from './features/formations/FormationGrid.tsx';
import {saveFilters as saveFormationFilters,useFilters as useFormationFilters} from './features/formations/filters.ts';
import {FormationContext,formationFrame,type FormationView} from './features/formations/formation-overlay.ts';
import {useMarketGrid} from './features/market-grid/use-market-grid.ts';
import {useChartGridLayout} from './features/chart/use-chart-grid-layout.ts';
import {ChartPages} from './features/chart/ChartPages.tsx';
import {BtcGuardIndicator} from './features/screener/BtcGuard.tsx';
import {api,mutation,isUnauthorized,onUnauthorized} from './api.ts';
import './style.css';
import {PriceAlertsProvider,PriceAlertNotifications,usePriceAlerts} from './features/price-alerts/PriceAlerts.tsx';
import {CopyTicker} from './components/CopyTicker.tsx';
import {TooltipProvider} from './components/Tooltip.tsx';
import {ThemeProvider} from './theme.tsx';
import {Icon} from './components/Icon.tsx';
import {FavoritesToggle,FavoriteRail} from './features/watchlist/FavoriteRail.tsx';
import {FavoriteButton} from './features/watchlist/Favorites.tsx';
import './theme.css';
import './obsidian.css';
import './components/controls.css';

const number=(value:unknown)=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(Number(value)).replace(/\s/g,' ');
const timestamp=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const browserOnly=import.meta.env?.MODE==='browser';
const signalRules=Object.keys(labels) as RuleId[];
function symbol(id:string){return id.split(':')[2];}
function Brand(){return <div className="brand"><Icon name="brand" size={26}/><span>Контур</span></div>;}
function ScreenerMarkerShortcut({onToggle}:{onToggle:()=>void}){
  useChartShortcut('signalMarkers',true,onToggle);
  return null;
}
function Login({onLogin}:{onLogin:(csrf:string)=>void}) {
  const [error,setError]=useState('');
  const [waiting,setWaiting]=useState(false);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password=String(new FormData(event.currentTarget).get('password'));
    setWaiting(true);setError('');
    try{
      const session=await api<{csrf:string}>('login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})});
      onLogin(session.csrf);
    } catch(e){setError((e as Error).message);}
    finally{setWaiting(false);}
  }
  return <main className="login-page"><form className="login" onSubmit={submit}>
    <span className="brand-mark" aria-hidden="true">К</span><h1>Контур</h1>
    <label>Пароль владельца<input autoFocus name="password" required autoComplete="current-password" type="password"/></label>
    {error&&<p className="error" role="alert">{error}</p>}
    <button type="submit" className="primary" disabled={waiting}>{waiting?'Вход…':'Войти'}</button>
  </form></main>;
}
function mergeBars(existing:Bar[],incoming:Bar[]) {
  const map=new Map(existing.map(bar=>[bar.openAt,bar]));
  for(const bar of incoming) {
    const old=map.get(bar.openAt);
    if(!old||bar.revision>old.revision||(bar.revision===old.revision&&bar.final&&!old.final)) map.set(bar.openAt,bar);
  }
  return [...map.values()].sort((a,b)=>a.openAt-b.openAt).slice(-1000);
}
const mergePoints=<T extends {time:number}>(a:T[],b:T[])=>[...new Map([...a,...b].map(x=>[x.time,x])).values()]
  .sort((x,y)=>x.time-y.time).slice(-20_000);
const blankChart=(id:string):Chart=>({instrumentId:id,bars:[],signals:[],oi:[],liq:[],status:'Наблюдение'});
type Tab='density'|'formations'|'playbook'|'screener'|'market'|'watchlist'|'listings';
const exchangeOptions=[['all','Все биржи'],...exchanges.map(id=>[id,exchangeNames[id]] as const)] as const;
type Venue=typeof exchangeOptions[number][0];
function VenueSelector({label,value,onChange}:{label:string;value:Venue;onChange:(venue:Venue)=>void}){
  return <div><h3>{label}</h3>
    <div className="segment" role="group" aria-label={label}>{exchangeOptions.map(([id,name])=>
      <button type="button" key={id} aria-pressed={value===id}
        onClick={()=>{if(id!==value)onChange(id);}}>{name}</button>)}</div>
  </div>;
}
function FormationVenues(){
  const filters=useFormationFilters();
  return <VenueSelector label="Биржи формаций" value={filters.venue} onChange={venue=>saveFormationFilters({...filters,venue})}/>;
}
type Detail={id:string;formation?:FormationView;tradeAt?:number;ids?:string[];signal?:Signal;frame:ChartFrame;startLive?:boolean;expanded?:boolean};
const retryMs=(attempt:number)=>Math.min(30_000,1500*2**attempt);
function Dashboard({csrf,onLogout}:{csrf:string;onLogout:()=>void}) {
  const priceAlerts=usePriceAlerts();
  const priceReceive=priceAlerts.receive,priceRefresh=priceAlerts.refresh;
  const [data,setData]=useState<Bootstrap>();
  const [charts]=useState(createChartCache);
  useEffect(()=>clearRecentCharts,[]);
  const [connection,setConnection]=useState('Подключение');
  const [error,setError]=useState('');
  const grid=data?.workspace.value.size??9;
  const [frame,setFrame]=useState<ChartFrame>(()=>{
    const saved=storage.getItem('kontur.chartFrame');
    return chartFrames.find(frame=>frame===saved)??'3m';
  });
  const [paused,setPaused]=useState(false);
  const [frozen,setFrozen]=useState<string[]>([]);
  const [hiddenRules,setHiddenRules]=useState(()=>{
    const saved=storage.getItem('kontur.hiddenRules')?.split(',')??[];
    return new Set(signalRules.filter(rule=>saved.includes(rule)));
  });
  const [signalMarkers,setSignalMarkers]=useState(()=>storage.getItem('kontur.screenerSignalMarkers')!=='false');
  const toggleSignalMarkers=useCallback(()=>setSignalMarkers(visible=>!visible),[]);
  useEffect(()=>storage.setItem('kontur.screenerSignalMarkers',String(signalMarkers)),[signalMarkers]);
  const [screenerSignals,setScreenerSignals]=useState<Signal[]>([]);
  const [detail,setDetail]=useState<Detail>();
  const [watchId,setWatchId]=useState('');
  const [tab,setTab]=useState<Tab>(browserOnly?'market':'screener');
  const [listingRevision,setListingRevision]=useState(0);
  const [densityTarget,setDensityTarget]=useState<{instrument:string;id:string}>();
  const [densityId,setDensityId]=useState('');
  const [densitySettings,setDensitySettings]=useState(false);
  const [formationSettings,setFormationSettings]=useState(false);
  const [settingsOpen,setSettingsOpen]=useState(false);
  const marketExchanges=data?.workspace.value.marketExchanges??data?.workspace.value.exchanges;
  const marketVenue=marketExchanges?.length===1?marketExchanges[0]:'all';
  const initialDepth=visibleChartDepth(data?.settings.value);
  const [railOpen,setRailOpen]=useState(false);
  const closeRail=useCallback(()=>setRailOpen(false),[]);
  const screenActive=!detail&&!settingsOpen;
  const market=useMarketGrid(screenActive&&tab==='market',marketVenue,initialDepth,screenActive&&railOpen&&(tab==='screener'||tab==='market'));
  const screenerZoom=useSharedChartZoom(initialDepth);
  const [recent,setRecent]=useState<Signal[]>([]);
  const [pumpRevisions,setPumpRevisions]=useState<Record<string,number>>({});
  const [ticker,setTicker]=useState('');
  const [showPins,setShowPins]=useState(false);
  const [matches,setMatches]=useState<{value:Instrument;status:string}[]>([]);
  const [online,setOnline]=useState(0);
  const socket=useRef<WebSocket|null>(null);
  const generation=useRef(0);
  const activeIds=useRef<string[]>([]);
  const cursor=useRef(0);
  const chartKey=useRef('');
  const chartDeltas=useRef(new Map<string,Chart>());
  const pins=data?.workspace.value.pins??[];
  const selectedExchanges=data?.workspace.value.exchanges;
  const filter=selectedExchanges?.length===1?selectedExchanges[0]:'all';
  const signalsByInstrument=useMemo(()=>visibleSignals(screenerSignals,hiddenRules),[screenerSignals,hiddenRules]);
  const ranked=[...signalsByInstrument.keys()];
  const visible=visibleOrder(pins,ranked,filter,grid,paused?frozen.filter(id=>pins.includes(id)||signalsByInstrument.has(id)):null);
  const screenerLayout=useChartGridLayout(grid);
  const [screenerPage,setScreenerPage]=useState(1);
  useEffect(()=>setScreenerPage(1),[screenerLayout.capacity,grid,filter]);
  const screenerPages=Math.max(1,Math.ceil(visible.length/screenerLayout.capacity));
  const currentScreenerPage=Math.min(screenerPage,screenerPages);
  const visiblePage=visible.slice((currentScreenerPage-1)*screenerLayout.capacity,currentScreenerPage*screenerLayout.capacity);
  const backgroundAlerts=settingsOpen||tab!=='screener';
  const signalAlerts=useSignalAlerts(visible,!backgroundAlerts&&!paused,hiddenRules,backgroundAlerts,filter);
  const screenerMuted=signalAlerts.preferences.muted||signalAlerts.preferences.sound==='off'||signalAlerts.preferences.volume===0;
  const receiveAlert=signalAlerts.receive;
  const marketIds=market.leaders.map(row=>row.id);
  const subscribed=tab==='density'?[detail?.id??densityId].filter(Boolean):tab==='formations'?(detail?[detail.id]:[]):tab==='market'?(detail?[detail.id,...marketIds.filter(id=>id!==detail.id)].slice(0,9):marketIds).sort():
    tab==='watchlist'?[detail?.id??watchId].filter(Boolean):
    detail?[detail.id,...visiblePage.filter(id=>id!==detail.id)].slice(0,9):visiblePage;
  const idsKey=subscribed.join(',');
  activeIds.current=subscribed;

  useEffect(()=>{
    let stopped=false;
    let retry:ReturnType<typeof setTimeout>|undefined;
    let chartRefresh:ReturnType<typeof setTimeout>|undefined;
    const bootstrapRequest=new AbortController();
    let bootstrapDelay=1000;
    let disconnects=0;
    let stopRecovery:(()=>void)|undefined;
    const load=async()=>{
      try {
        const snapshot=await api<Bootstrap>('bootstrap',{signal:withTimeout(bootstrapRequest.signal,15_000)});
        if(stopped) return;
        bootstrapDelay=1000;
        setError('');
        cursor.current=snapshot.cursor;
        setData(snapshot);
        setPumpRevisions({});
        setRecent(snapshot.signals);
        setScreenerSignals([...snapshot.signals,...snapshot.signalAlternatives??[]].sort((a,b)=>b.seq-a.seq));
        if(browserOnly){
          const {startScanner}=await import('./browser-market.ts');
          if(!stopped)stopRecovery=startScanner(setConnection,s=>{
            receiveAlert(s);
            setScreenerSignals(old=>[s,...old.filter(i=>i.instrumentId!==s.instrumentId||i.ruleId!==s.ruleId)]);
            setRecent(old=>[s,...old].slice(0,200));
          });
        }else connect(false);
      } catch(e) {
        if(stopped) return;
        if(isUnauthorized(e)) return;
        setError((e as Error).message);
        retry=setTimeout(()=>void load(),bootstrapDelay);
        bootstrapDelay=Math.min(30_000,bootstrapDelay*2);
      }
    };
    const connect=(refreshSources=true)=>{
      if(stopped) return;
      const ws=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/ws');
      let resync=false;
      let feedReady=false;
      let priceReady=false;
      let priceChanged=false;
      let pricePending:PriceAlertEvent[]=[];
      let readyAt:number|undefined;
      const recoverPrices=()=>{
        if(priceReady)return;
        const controller=new AbortController();
        const {signal}=controller;
        let failures=0;
        let timer:ReturnType<typeof setTimeout>;
        async function recover(){
          const applied=await priceRefresh(true,signal).catch(()=>false);
          if(signal.aborted||stopped||socket.current!==ws||ws.readyState!==WebSocket.OPEN)return;
          if(!applied){timer=setTimeout(()=>void recover(),retryMs(failures++));return;}
          priceReady=true;
          const pending=pricePending.sort((a,b)=>a.seq-b.seq);
          pricePending=[];
          for(const event of pending)priceReceive(event,false);
          if(pending.length||priceChanged)void priceRefresh().catch(()=>{});
          priceChanged=false;
        }
        void recover();
        return ()=>{controller.abort();clearTimeout(timer);};
      };
      socket.current=ws;
      ws.onopen=()=>{
        if(stopped||socket.current!==ws)return;
        stopRecovery=whileVisible(recoverPrices);
        setConnection('Синхронизация');
        setOnline(x=>x+1);
        ws.send(JSON.stringify({type:'feed.subscribe',afterSeq:cursor.current}));
        if(refreshSources) void api<Bootstrap>('bootstrap',{signal:AbortSignal.timeout(5000)}).then(snapshot=>{
          if(stopped||socket.current!==ws||ws.readyState!==WebSocket.OPEN) return;
          setData(old=>{
            if(!old) return old;
            const sources={...old.sources};
            for(const exchange of exchanges) {
              const status=snapshot.sources[exchange];
              if(status&&status.at>(sources[exchange]?.at??-1)) sources[exchange]=status;
            }
            return {...old,sources,
              workspace:snapshot.workspace.version>old.workspace.version?snapshot.workspace:old.workspace,
              settings:snapshot.settings.version>old.settings.version?snapshot.settings:old.settings};
          });
        }).catch(()=>{});
      };
      ws.onmessage=event=>{
        if(stopped||socket.current!==ws) return;
        const message=parseServerMessage(event.data);
        if(!message)return;
        if('generation' in message){
          const id=message.type==='chart.snapshot'?message.chart.instrumentId:message.instrumentId;
          if(message.generation!==generation.current||!activeIds.current.includes(id)) return;
        }
        switch(message.type) {
          case 'price-alert.created':
            if(priceReady)priceReceive(message.event);
            else if(pricePending.length<500)pricePending.push(message.event);
            else {resync=true;ws.close();}
            break;
          case 'price-alert.changed':
            if(priceReady&&!document.hidden)void priceRefresh().catch(()=>{});
            else priceChanged=true;
            break;
          case 'feed.ready':
            setConnection('В эфире');
            readyAt??=Date.now();
            feedReady=true;
            break;
          case 'signal.created': {
            const s=message.signal;
            if(s.seq<=cursor.current) break;
            cursor.current=s.seq;
            if(feedReady) receiveAlert(s);
            setScreenerSignals(old=>[s,...old.filter(i=>i.instrumentId!==s.instrumentId||i.ruleId!==s.ruleId)]);
            setRecent(old=>[s,...old.filter(i=>i.id!==s.id)].slice(0,200));
            break;
          }
          case 'source.status':
            setData(old=>old&&({...old,sources:{...old.sources,[message.exchange]:message.status}}));
            break;
          case 'chart.snapshot': {
            const incoming=message.chart;
            const pending=chartDeltas.current.get(incoming.instrumentId);
            charts.set({...incoming,bars:mergeBars(incoming.bars,pending?.bars??[]),
              oi:mergeChartOi(incoming.oi,pending?.oi).slice(-20_000),liq:mergePoints(incoming.liq,pending?.liq??[])});
            break;
          }
          case 'chart.invalidate':
            clearTimeout(chartRefresh);
            chartRefresh=setTimeout(()=>{if(!stopped&&socket.current===ws)setOnline(x=>x+1);},180);
            break;
          case 'chart.patch': {
            const prior=chartDeltas.current.get(message.instrumentId)??blankChart(message.instrumentId);
            chartDeltas.current.set(message.instrumentId,{...prior,bars:mergeBars(prior.bars,[message.bar]).slice(-30)});
            const chart=charts.get(message.instrumentId)??blankChart(message.instrumentId);
            charts.set({...chart,bars:mergeBars(chart.bars,[message.bar])});
            break;
          }
          case 'chart.panels': {
            const patch=(chart:Chart)=>({...chart,oi:message.oi?mergeChartOi(chart.oi,[message.oi]).slice(-20_000):chart.oi,
              liq:message.liq?mergePoints(chart.liq,[message.liq]):chart.liq});
            chartDeltas.current.set(message.instrumentId,patch(chartDeltas.current.get(message.instrumentId)??blankChart(message.instrumentId)));
            charts.set(patch(charts.get(message.instrumentId)??blankChart(message.instrumentId)));
            break;
          }
          case 'pump.updated':
            setPumpRevisions(old=>{
              const next={...old};
              delete next[message.id];
              next[message.id]=(old[message.id]??0)+1;
              const keys=Object.keys(next);
              if(keys.length>1000)delete next[keys[0]];
              return next;
            });
            break;
          case 'resync.required':
            resync=true;
            ws.close();
            break;
        }
      };
      ws.onclose=event=>{
        if(stopped||socket.current!==ws) return;
        stopRecovery?.();
        clearTimeout(chartRefresh);
        setConnection('Связь прервана');
        chartKey.current='';
        if(readyAt!==undefined&&Date.now()-readyAt>=10_000)disconnects=0;
        const reconnect=()=>{
          if(!stopped)retry=setTimeout(()=>resync?void load():connect(),retryMs(disconnects++));
        };
        if(event.code===1008) {
          void api('session',{signal:AbortSignal.timeout(10_000)}).then(reconnect,error=>{
            if(!isUnauthorized(error))reconnect();
          });
        } else reconnect();
      };
    };
    void load();
    return ()=>{stopped=true;stopRecovery?.();bootstrapRequest.abort();clearTimeout(retry);clearTimeout(chartRefresh);socket.current?.close();};
  },[charts,onLogout,receiveAlert,priceReceive,priceRefresh]);
  useEffect(()=>{
    const ws=socket.current;
    if(!ws||ws.readyState!==WebSocket.OPEN) return;
    const next=online+'|'+idsKey;
    if(chartKey.current===next) return;
    chartKey.current=next;
    chartDeltas.current=new Map();
    const active=activeIds.current;
    charts.retain(active);
    ws.send(JSON.stringify({type:'chart.subscribe',ids:activeIds.current,generation:++generation.current}));
  },[charts,idsKey,online]);

  async function saveWorkspace(update:Partial<Workspace>) {
    if(!data) return;
    try{
      const workspace=await api<Bootstrap['workspace']>('workspace',mutation(csrf,'PUT',{
        expectedVersion:data.workspace.version,value:{...data.workspace.value,...update},
      }));
      setData(prev=>prev&&workspace.version>prev.workspace.version?{...prev,workspace}:prev);
      return workspace;
    }catch(e){
      setError((e as Error).message);
      if(e instanceof Error&&'status' in e&&e.status===409){
        const latest=await api<Bootstrap['workspace']>('workspace',{signal:AbortSignal.timeout(8000)}).catch(()=>undefined);
        if(latest)setData(prev=>prev&&latest.version>prev.workspace.version?{...prev,workspace:latest}:prev);
      }
    }
  }
  function pin(id:string) {
    void saveWorkspace({pins:pins.includes(id)?pins.filter(x=>x!==id):[...pins,id]});
  }
  function movePin(id:string) {
    const i=pins.indexOf(id);
    if(i<1) return;
    const next=[...pins];
    [next[i-1],next[i]]=[next[i],next[i-1]];
    void saveWorkspace({pins:next});
  }
  useEffect(()=>{
    if(!settingsOpen||!showPins) return;
    let stopped=false;
    const timer=setTimeout(()=>{void api<typeof matches>('instruments?q='+encodeURIComponent(ticker)).then(rows=>{if(!stopped)setMatches(rows);}).catch(e=>{if(!stopped)setError(e.message);});},150);
    return ()=>{stopped=true;clearTimeout(timer);};
  },[showPins,settingsOpen,ticker]);
  function closeSettings(){
    setSettingsOpen(false);
    setShowPins(false);
  }

  async function logout(everywhere:boolean){
    await api(everywhere?'logout-all':'logout',mutation(csrf,'POST'));
    onLogout();
  }
  function toggleRule(rule:RuleId) {
    const next=new Set(hiddenRules);
    if(!next.delete(rule)) next.add(rule);
    setHiddenRules(next);
    storage.setItem('kontur.hiddenRules',[...next].join(','));
  }
  useEffect(()=>{
    const open=(event:Event)=>{const id=(event as CustomEvent<string>).detail;setTab('watchlist');setWatchId(id);setDetail({id,frame:'3m',startLive:true});setSettingsOpen(false);};
    window.addEventListener('kontur.open-price-alert',open);
    return ()=>window.removeEventListener('kontur.open-price-alert',open);
  },[]);
  const notifications=<><SignalNotifications background={backgroundAlerts} alerts={signalAlerts} onOpen={()=>{
    setTab('screener');setDetail(undefined);closeSettings();
  }}><DensityNotifications/></SignalNotifications><PriceAlertNotifications onOpen={id=>{setTab('watchlist');setWatchId(id);setDetail({id,frame:'3m',startLive:true});closeSettings();}}/></>;
  const sequence=detail?.ids??(tab==='market'?marketIds:tab==='screener'?visible:[]);
  const move=detail&&!detail.signal&&sequence.length>1&&sequence.includes(detail.id)?(direction:number)=>{
    const id=sequence[(sequence.indexOf(detail.id)+direction+sequence.length)%sequence.length];
    setDetail({...detail,id,ids:sequence});
    if(tab==='watchlist')setWatchId(id);
  }:undefined;
  const openExpanded=(frame:ChartFrame,historical:boolean)=>{
    if(detail)setDetail({...detail,frame,expanded:true,startLive:!historical});
  };
  const railToggle=<FavoritesToggle open={railOpen} toggle={()=>setRailOpen(value=>!value)}/>;
  const rail=<FavoriteRail visible={railOpen} close={closeRail} blocked={!!detail||settingsOpen} onMark={setWatchId}
    catalog={market.catalog} loading={market.catalogLoading} failed={market.catalogFailed}
    open={(id,ids)=>setDetail({id,frame:tab==='market'?market.frame:frame,ids})}/>;
  return <DensityProvider alerts={{desktop:signalAlerts.preferences.desktop,sound:signalAlerts.sound,open:row=>{
    setDensityTarget({id:row.id,instrument:row.instrument});setDensityId(row.instrument);
    setTab('density');setDetail(undefined);closeSettings();closeRail();
  }}} active={!browserOnly&&!!data} config={data?.settings.value.density}><DrawingProvider csrf={csrf}>{tab==='screener'&&!settingsOpen&&<ScreenerMarkerShortcut onToggle={toggleSignalMarkers}/>}
    <ChartFeedContext.Provider value={{sources:data?.sources??{},
    socketInterrupted:browserOnly||connection==='Связь прервана'}}><div data-rail={railOpen} className={'shell obs'+(tab==='screener'||tab==='market'||tab==='formations'||tab==='density'||tab==='playbook'?' shell-chart-tabs':'')}>
    <header className="top"><Brand/><nav aria-label="Разделы">{([
      ['screener','Скринер','pulse'],['market','Сетка','grid'],['formations','Формации','trend'],['density','Плотности','density'],['watchlist','Список наблюдения','bookmark'],['listings','Листинги','list'],['playbook','Плэйбук','book'],
    ] as const).filter(([key])=>!browserOnly||key!=='listings'&&key!=='formations'&&key!=='density').map(([key,label,icon])=><button key={key} aria-label={label} title={label} className={tab===key?'active':''} aria-current={tab===key?'page':undefined}
      onClick={()=>{if(key!=='density')setDensityTarget(undefined);setTab(key);setDetail(undefined);}}><Icon name={icon}/><span>{label}</span>{key==='density'&&<DensityCount/>}</button>)}</nav>
      <div className="top-end"><Sessions/><span data-tooltip={browserOnly?'Сканирование изменений цены работает, пока вкладка видна. Настройки хранятся в этом браузере.':undefined} className={'live '+(connection==='В эфире'?'connected':'')}>{connection}</span>
        <button type="button" className="settings-toggle" data-tooltip="Настройки" aria-label="Настройки" aria-haspopup="dialog"
          onClick={()=>{setDensitySettings(false);setFormationSettings(false);setSettingsOpen(true);}}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M10 3h4l.6 2.6 1.7 1 2.5-.8 2 3.4-1.9 1.8v2l1.9 1.8-2 3.4-2.5-.8-1.7 1L14 21h-4l-.6-2.6-1.7-1-2.5.8-2-3.4 1.9-1.8v-2L3.2 9.2l2-3.4 2.5.8 1.7-1L10 3Z"/>
            <circle cx="12" cy="12" r="3"/>
          </svg>
        </button>
      </div>
    </header>
    <ChartScreenActive.Provider value={screenActive}>
    <main className={'content'+(tab==='watchlist'?' content-watchlist':tab==='market'||tab==='formations'?' content-market-grid':tab==='screener'?' content-screener':'')}>
      {tab==='screener'&&<div className="screener-toolbar obs-tools" role="group" aria-label="Управление графиками скринера">
        {railToggle}
        <Timeframes value={frame} label="Таймфрейм скринера" onChange={next=>{setFrame(next);storage.setItem('kontur.chartFrame',next);}}/>
        <ChartZoomButton enabled={screenerZoom.enabled} onToggle={screenerZoom.toggle} shortcutsEnabled={!detail&&!settingsOpen}/>
        <div className="screener-end">
        {!browserOnly&&<BtcGuardIndicator revision={data?.settings.version}/>}
        <button type="button" className="screener-mute" aria-pressed={screenerMuted}
          aria-label={screenerMuted?'Включить звук скринера':'Выключить звук скринера'}
          data-tooltip={screenerMuted?'Звук скринера выключен · нажмите для включения':'Выключить звук скринера'}
          onClick={()=>signalAlerts.setPreferences(previous=>screenerMuted?{...previous,muted:false,
            sound:previous.sound==='off'?'double':previous.sound,volume:previous.volume===0?1:previous.volume}:{...previous,muted:true})}>
          <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M3 7h3l4-3v12l-4-3H3Z"/>
            {screenerMuted?<path d="m14 7 4 6m0-6-4 6"/>:<path d="M13 6c3 2 3 6 0 8m3-10c5 3 5 9 0 12"/>}
          </svg><span>{screenerMuted?'Без звука':'Звук'}</span>
        </button>
        <div className="segment" role="group" aria-label="Сетка">
          {([4,9] as const).map(size=><button key={size} aria-pressed={grid===size}
            onClick={()=>void saveWorkspace({size})}>{size===4?'2×2':'3×3'}</button>)}</div>
        </div>
      </div>}
      {error&&<p className="error" role="alert">{error}</p>}
      {tab==='playbook'&&<Suspense fallback={<p>Загружаю плэйбук…</p>}><Playbook active={screenActive} venue={marketVenue==='all'?'binance':marketVenue}/></Suspense>}
      {tab==='watchlist'&&<Watchlist feed={market.watchFeed} selected={watchId} onSelect={setWatchId} charts={charts} initialDepth={initialDepth}
        onOpen={(id,frame,ids)=>setDetail({id,frame,ids})}/>}
      {tab==='density'&&<DensityBoard key={densityTarget?.id??'browse'} initialLevel={densityTarget} charts={charts} initialDepth={initialDepth} onSelect={setDensityId} onMark={setWatchId}
        onSettings={()=>{setDensitySettings(true);setSettingsOpen(true);}}
        onOpen={(id,frame,ids,expanded)=>setDetail({id,frame,ids,expanded,startLive:true})}/>}
      {tab==='formations'&&<FormationGrid active={screenActive} onMark={setWatchId}
        onSettings={()=>{setDensitySettings(false);setFormationSettings(true);setSettingsOpen(true);}}
        onOpen={(formation,expanded)=>setDetail({formation,id:formation.item.instrument,frame:formationFrame(formation.item),startLive:true,expanded})}/>}
      {tab==='market'&&<MarketGrid rail={rail} railToggle={railToggle} onMark={setWatchId} market={market} charts={charts} shortcutsEnabled={!detail&&!settingsOpen} initialDepth={initialDepth}
        onOpen={(id,frame)=>setDetail({id,frame})} onOpenExpanded={(id,frame)=>setDetail({id,frame,expanded:true})}/>}
      {tab==='listings'&&<Listings revision={listingRevision}/>}
      {tab==='screener'&&<div className="board-body">{rail}
        {visible.length?<section className={'tiles grid-'+grid} aria-label="Графики инструментов" ref={screenerLayout.ref} style={screenerLayout.style}>{visiblePage.map(id=><LiveChart cache={charts} key={id} id={id}>{chart=>{
          const s=signalsByInstrument.get(id);
          const highlight=signalAlerts.highlights.get(id);
          const alertColor=highlight&&signalAlerts.preferences.color;
          return <article className="signal-card" data-testid="signal-card" data-signal-color={alertColor}
            aria-label={alertColor?'Новый сигнал '+symbol(id):undefined}>
            <SignalCardHeader identity={<><CopyTicker className="ticker" symbol={symbol(id)}/>
              <span className="exchange" data-venue={id.split(':')[0]}>{exchangeName(id)}</span></>}
              label={s?labels[s.ruleId]+(s.ruleId==='volume'?' ×'+number(s.evidence.multiple)+' · '+number(s.evidence.turnover)+' USDT':
                s.ruleId==='liq'?' · '+number(s.evidence.total)+' USDT':' · '+number(s.evidence.percent)+'%'):undefined}
              onOpen={()=>{if(s)setDetail({id,signal:s,frame});}}
              actions={<>{s&&<time>{timestamp.format(s.marketAt)}</time>}
                <button onClick={()=>pin(id)} data-tooltip={pins.includes(id)?'Открепить':'Закрепить'} aria-label={pins.includes(id)?'Открепить '+symbol(id):'Закрепить '+symbol(id)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" fill={pins.includes(id)?'currentColor':'none'} aria-hidden="true"><path d="M15 3l6 6-4 1-4 5-1 4-7-7 4-1 5-4z M8 16l-5 5"/></svg></button>
                <ChartOpenButtons onMark={setWatchId} id={id} label={'Развернуть график '+symbol(id)} onOpen={()=>setDetail({id,frame})}
                  onOpenExpanded={()=>setDetail({id,frame,expanded:true})}/>
              </>}/>
            <ScreenerChart onExpand={()=>setDetail({id,frame,expanded:true})} key={frame} id={id} chart={chart} recent={recent} hiddenRules={hiddenRules} frame={frame}
              initialDepth={initialDepth} showSignalMarkers={signalMarkers} sharedZoom={screenerZoom.forChart(id)}/>
            <CardMetrics id={id} count={s?.count24h} status={chart?.status}/>
            {highlight&&<SignalAlertRing key={highlight.seq} startedAt={highlight.startedAt}/>}
          </article>;
        }}</LiveChart>)}</section>:<section className="empty"><div className="waiting-icon" aria-hidden="true">⌁</div>
          <h2>{data?(hiddenRules.size?'Нет сигналов по выбранным правилам':'Сигналов пока нет'):'Загружаю скринер'}</h2>
          <p>{data?(hiddenRules.size?'Включите нужные сигналы в разделе «Настройки → Сигналы».':browserOnly?'Слежу за ростом и падением цены, пока вкладка видна. Пороги можно изменить в настройках.':'Карточки появятся, когда инструмент пересечёт порог.'):'Получаю последние события и состояние источников.'}</p></section>}
      </div>}
      {tab==='screener'&&visible.length>0&&screenerLayout.compact&&<ChartPages label="Страницы скринера" page={currentScreenerPage} pageCount={screenerPages} onChange={setScreenerPage}/>}
    </main>
    </ChartScreenActive.Provider>
    {detail&&<FormationContext.Provider value={detail.formation}><LiveChart cache={charts} id={detail.id}>{chart=>detail.expanded?<ExpandedInstrument key={detail.id+'|'+(detail.signal?.id??'live')}
      id={detail.id} move={move} tradeAt={detail.tradeAt} startLive={detail.startLive} signal={detail.signal} chart={chart} initialDepth={initialDepth}
      onClose={()=>setDetail(undefined)}
      onOpenSingle={(id,frame,historical)=>setDetail({...detail,id,frame,expanded:false,startLive:!historical})}>{notifications}</ExpandedInstrument>:
    <InstrumentPanel onOpenExpanded={openExpanded} tradeAt={detail.tradeAt} key={detail.id+'|'+(detail.signal?.id??'live')} id={detail.id} signal={detail.signal} chart={chart} initialFrame={detail.frame}
      initialDepth={initialDepth}
      startLive={detail.startLive} hiddenRules={tab==='screener'?hiddenRules:undefined}
      showSignalMarkers={tab==='screener'?signalMarkers:tab!=='watchlist'}
      revision={detail.signal?pumpRevisions[detail.signal.id]??0:0} onClose={()=>setDetail(undefined)}/>}</LiveChart></FormationContext.Provider>}
    {settingsOpen&&<Settings startDensity={densitySettings} startFormations={formationSettings} onListingsChanged={()=>setListingRevision(n=>n+1)} initial={data?.settings} csrf={csrf} signalAlerts={signalAlerts}
      onClose={closeSettings} onLogout={logout}
        onSaved={settings=>setData(prev=>prev&&({...prev,settings}))} hiddenRules={hiddenRules} onToggleRule={toggleRule}
        exchangeSelection={<div className="settings-exchanges">
          <VenueSelector label="Биржи скринера" value={filter}
            onChange={id=>void saveWorkspace({exchanges:id==='all'?[...exchanges]:[id]})}/>
          <VenueSelector label="Биржи сетки" value={marketVenue}
            onChange={id=>void saveWorkspace({marketExchanges:id==='all'?[...exchanges]:[id]})}/>
          {!browserOnly&&<FormationVenues/>}
        </div>}
        chartControls={<><LayoutSettings/>
          <div className="settings-chart-actions">
            <button type="button" aria-expanded={showPins} aria-controls="screener-pins"
              onClick={()=>setShowPins(!showPins)}>Закрепления {pins.length>grid?'· +'+(pins.length-grid):''}</button>
            <button type="button" aria-pressed={paused} onClick={()=>{
              if(!paused)setFrozen(visibleOrder(pins,ranked,'all',9,null));
              setPaused(!paused);
            }}>{paused?'Возобновить':'Пауза'}</button>
          </div>
          {showPins&&<section className="pin-panel" id="screener-pins" aria-label="Закреплённые инструменты">
            <label>Найти инструмент<input value={ticker} onChange={e=>setTicker(normalizeSymbolQuery(e.target.value))} placeholder="Например, BTCUSDT"/></label>
            <div className="pin-list">{pins.map((id,i)=><div key={id}><FavoriteButton id={id}/><button type="button" onClick={()=>pin(id)}>Убрать {symbol(id)} · {exchangeName(id)}</button>
              {i>0&&<button type="button" onClick={()=>movePin(id)} aria-label={'Переместить выше '+symbol(id)}>↑</button>}</div>)}</div>
            <div className="pin-list">{matches.filter(({value})=>!pins.includes(value.id)).slice(0,12).map(({value,status})=><button type="button" key={value.id}
              onClick={()=>pin(value.id)}>+ {value.symbol} · {exchangeName(value.id)}{status==='trading'?'':' · архив'}</button>)}</div>
          </section>}
        </>}>{notifications}</Settings>}
    {!settingsOpen&&!detail?.expanded&&notifications}
  </div></ChartFeedContext.Provider></DrawingProvider></DensityProvider>;
}
function App() {
  if(browserOnly)return <PriceAlertsProvider csrf=""><Dashboard csrf="" onLogout={ignoreLogout}/></PriceAlertsProvider>;
  return <PrivateApp/>;
}
const ignoreLogout=()=>{};
function PrivateApp() {
  const [session,setSession]=useState<string|null|undefined>(undefined);
  const logout=useRef(()=>setSession(null));
  const [unavailable,setUnavailable]=useState(false);
  const [attempt,setAttempt]=useState(0);
  useLayoutEffect(()=>{
    if(session)return onUnauthorized(()=>setSession(null));
  },[session]);
  useEffect(()=>{
    if(session!==undefined)return;
    const controller=new AbortController();
    const signal=withTimeout(controller.signal,10_000);
    void api<{csrf:string}>('session',{signal}).then(result=>{
      if(!result?.csrf||typeof result.csrf!=='string')throw Error('Invalid session');
      if(!controller.signal.aborted)setSession(result.csrf);
    }).catch(error=>{
      if(controller.signal.aborted)return;
      if(isUnauthorized(error))setSession(null);
      else setUnavailable(true);
    });
    return ()=>controller.abort();
  },[attempt,session]);
  if(session===undefined) return <main className="login-page"><section className="login"><Brand/>
    {unavailable?<><p role="alert">Не удалось проверить сессию. Проверьте соединение и повторите попытку.</p>
      <button type="button" className="primary" onClick={()=>{setUnavailable(false);setAttempt(x=>x+1);}}>Повторить</button></>:
      <p role="status">Проверяю сессию…</p>}
  </section></main>;
  return session?<PriceAlertsProvider csrf={session}><VatagaProvider csrf={session}>
    <Dashboard csrf={session} onLogout={logout.current}/>
  </VatagaProvider></PriceAlertsProvider>:<Login onLogin={setSession}/>;
}
createRoot(document.getElementById('root')!).render(<ThemeProvider><TooltipProvider><App/></TooltipProvider></ThemeProvider>);

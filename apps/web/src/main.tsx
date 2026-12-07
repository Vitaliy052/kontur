import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {recentChartDepth,usePreloadCharts} from './features/chart/recent-chart.ts';
import type {FormEvent} from 'react';
import {createRoot} from 'react-dom/client';
import type {Bootstrap,Chart,ServerMessage,Signal} from '../../../packages/contracts/src/wire.ts';
import type {PriceAlertEvent} from '../../../packages/contracts/src/price-alerts.ts';
import type {Bar,Instrument} from '../../../packages/contracts/src/market.ts';
import {normalizeSymbolQuery} from '../../../packages/contracts/src/symbols.ts';
import {screenerChartDepth,watchlistChartDepth} from '../../../packages/contracts/src/profile.ts';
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
import {DrawingProvider,useChartShortcut} from './features/chart/DrawingTools.tsx';
import {ChartFeedContext} from './features/chart/use-chart-fallback.tsx';
import {ruleLabels as labels,Settings} from './features/settings/Settings.tsx';
import {visibleOrder,visibleSignals} from './features/screener/order.ts';
import {CardMetrics} from './features/screener/CardMetrics.tsx';
import {SignalCardHeader} from './features/screener/SignalCardHeader.tsx';
import {SignalAlertRing,SignalNotifications,useSignalAlerts} from './features/screener/SignalAlerts.tsx';
import {Listings} from './features/listings/Listings.tsx';
import {MarketGrid} from './features/market-grid/MarketGrid.tsx';
import {useMarketGrid} from './features/market-grid/use-market-grid.ts';
import {useChartGridLayout} from './features/chart/use-chart-grid-layout.ts';
import {ChartPages} from './features/chart/ChartPages.tsx';
import {BtcGuardIndicator} from './features/screener/BtcGuard.tsx';
import {api,mutation} from './api.ts';
import './style.css';
import {PriceAlertsProvider,PriceAlertNotifications,usePriceAlerts} from './features/price-alerts/PriceAlerts.tsx';
import {CopyTicker} from './components/CopyTicker.tsx';
import {TooltipProvider} from './components/Tooltip.tsx';
import {ThemeProvider} from './theme.tsx';
import './theme.css';

const number=(value:unknown)=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(Number(value)).replace(/\s/g,' ');
const timestamp=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const signalRules=Object.keys(labels) as RuleId[];
function exchangeName(id:string){return id.startsWith('binance:')?'Binance':'Bybit';}
function symbol(id:string){return id.split(':')[2];}
function Brand(){return <div className="brand"><span className="brand-mark" aria-hidden="true">К</span><span>Контур</span></div>;}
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
type Tab='screener'|'market'|'watchlist'|'listings';
const exchangeOptions=[['all','Все биржи'],['binance','Binance'],['bybit','Bybit']] as const;
type Detail={id:string;signal?:Signal;frame:ChartFrame;startLive?:boolean;expanded?:boolean};
function Dashboard({csrf,onLogout}:{csrf:string;onLogout:()=>void}) {
  const priceAlerts=usePriceAlerts();
  const priceReceive=priceAlerts.receive,priceRefresh=priceAlerts.refresh;
  const [data,setData]=useState<Bootstrap>();
  const [charts,setCharts]=useState<Record<string,Chart>>({});
  const [connection,setConnection]=useState('Подключение');
  const [error,setError]=useState('');
  const [grid,setGrid]=useState<4|9>(9);
  const [frame,setFrame]=useState<ChartFrame>(()=>{
    const saved=localStorage.getItem('kontur.chartFrame');
    return chartFrames.find(frame=>frame===saved)??'3m';
  });
  const [paused,setPaused]=useState(false);
  const [frozen,setFrozen]=useState<string[]>([]);
  const [hiddenRules,setHiddenRules]=useState(()=>{
    const saved=localStorage.getItem('kontur.hiddenRules')?.split(',')??[];
    return new Set(signalRules.filter(rule=>saved.includes(rule)));
  });
  const [signalMarkers,setSignalMarkers]=useState(()=>localStorage.getItem('kontur.screenerSignalMarkers')!=='false');
  const toggleSignalMarkers=useCallback(()=>setSignalMarkers(visible=>!visible),[]);
  useEffect(()=>localStorage.setItem('kontur.screenerSignalMarkers',String(signalMarkers)),[signalMarkers]);
  const [screenerSignals,setScreenerSignals]=useState<Signal[]>([]);
  const [detail,setDetail]=useState<Detail>();
  const [watchId,setWatchId]=useState('');
  const [tab,setTab]=useState<Tab>('screener');
  const [settingsOpen,setSettingsOpen]=useState(false);
  const marketExchanges=data?.workspace.value.marketExchanges??data?.workspace.value.exchanges;
  const marketVenue=marketExchanges?.length===1?marketExchanges[0]:'all';
  const market=useMarketGrid(tab==='market',marketVenue);
  const screenerZoom=useSharedChartZoom();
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
  const exchanges=data?.workspace.value.exchanges;
  const filter=exchanges?.length===1?exchanges[0]:'all';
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
  const first=visible[0];
  const cardDepth=data?.settings.value.screenerChartDepth??screenerChartDepth.initial;
  const watchlistDepth=data?.settings.value.watchlistChartDepth??watchlistChartDepth.initial;
  usePreloadCharts(tab==='screener'&&!detail&&cardDepth<=recentChartDepth&&charts[first]?.bars.length>=30?first:undefined,frame,undefined,false);
  const marketIds=market.leaders.map(row=>row.id);
  const subscribed=tab==='market'?(detail?[detail.id,...marketIds.filter(id=>id!==detail.id)].slice(0,9):marketIds).sort():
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
    const load=async()=>{
      try {
        const snapshot=await api<Bootstrap>('bootstrap',{signal:AbortSignal.any([bootstrapRequest.signal,AbortSignal.timeout(15_000)])});
        if(stopped) return;
        bootstrapDelay=1000;
        setError('');
        cursor.current=snapshot.cursor;
        setData(snapshot);
        setGrid(snapshot.workspace.value.size);
        setRecent(snapshot.signals);
        setScreenerSignals([...snapshot.signals,...snapshot.signalAlternatives??[]].sort((a,b)=>b.seq-a.seq));
        connect(false);
      } catch(e) {
        if(stopped) return;
        if(e instanceof Error&&'status' in e&&e.status===401) {onLogout();return;}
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
      let priceRetry:ReturnType<typeof setTimeout>|undefined;
      const recoverPrices=()=>{
        if(stopped||socket.current!==ws||ws.readyState!==WebSocket.OPEN)return;
        void priceRefresh(true).then(applied=>{
          if(stopped||socket.current!==ws||ws.readyState!==WebSocket.OPEN)return;
          if(!applied){priceRetry=setTimeout(recoverPrices,1500);return;}
          priceReady=true;
          const pending=pricePending.sort((a,b)=>a.seq-b.seq);
          pricePending=[];
          for(const event of pending)priceReceive(event,false);
          if(pending.length||priceChanged)void priceRefresh().catch(()=>{});
          priceChanged=false;
        }).catch(()=>{priceRetry=setTimeout(recoverPrices,1500);});
      };
      socket.current=ws;
      ws.onopen=()=>{
        recoverPrices();
        setConnection('В эфире');
        setOnline(x=>x+1);
        ws.send(JSON.stringify({type:'feed.subscribe',afterSeq:cursor.current}));
        if(refreshSources) void api<Bootstrap>('bootstrap',{signal:AbortSignal.timeout(5000)}).then(snapshot=>{
          if(stopped||socket.current!==ws||ws.readyState!==WebSocket.OPEN) return;
          setData(old=>{
            if(!old) return old;
            const sources={...old.sources};
            for(const exchange of ['binance','bybit'] as const) {
              const status=snapshot.sources[exchange];
              if(status&&status.at>(sources[exchange]?.at??-1)) sources[exchange]=status;
            }
            return {...old,sources};
          });
        }).catch(()=>{});
      };
      ws.onmessage=event=>{
        if(stopped||socket.current!==ws) return;
        const message=JSON.parse(event.data) as ServerMessage;
        switch(message.type) {
          case 'price-alert.created':
            if(priceReady)priceReceive(message.event);
            else if(pricePending.length<500)pricePending.push(message.event);
            else {resync=true;ws.close();}
            break;
          case 'price-alert.changed':
            if(priceReady)void priceRefresh().catch(()=>{});
            else priceChanged=true;
            break;
          case 'feed.ready':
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
          case 'chart.snapshot':
            if(message.generation!==generation.current) break;
            setCharts(old=>{
              const incoming=message.chart;
              const pending=chartDeltas.current.get(incoming.instrumentId);
              return {...old,[incoming.instrumentId]:{...incoming,bars:mergeBars(incoming.bars,pending?.bars??[]),
                oi:mergeChartOi(incoming.oi,pending?.oi).slice(-20_000),liq:mergePoints(incoming.liq,pending?.liq??[])}};
            });
            break;
          case 'chart.invalidate':
            if(message.generation!==generation.current) break;
            clearTimeout(chartRefresh);
            chartRefresh=setTimeout(()=>{if(!stopped&&socket.current===ws)setOnline(x=>x+1);},180);
            break;
          case 'chart.patch':
            if(message.generation!==generation.current) break;
            {
              const prior=chartDeltas.current.get(message.instrumentId)??blankChart(message.instrumentId);
              chartDeltas.current.set(message.instrumentId,{...prior,bars:mergeBars(prior.bars,[message.bar]).slice(-30)});
            }
            setCharts(old=>{
              const chart=old[message.instrumentId]??blankChart(message.instrumentId);
              return {...old,[message.instrumentId]:{...chart,bars:mergeBars(chart.bars,[message.bar])}};
            });
            break;
          case 'chart.panels': {
            if(message.generation!==generation.current) break;
            const patch=(chart:Chart)=>({...chart,oi:message.oi?mergeChartOi(chart.oi,[message.oi]).slice(-20_000):chart.oi,
              liq:message.liq?mergePoints(chart.liq,[message.liq]):chart.liq});
            chartDeltas.current.set(message.instrumentId,patch(chartDeltas.current.get(message.instrumentId)??blankChart(message.instrumentId)));
            setCharts(old=>({...old,[message.instrumentId]:patch(old[message.instrumentId]??blankChart(message.instrumentId))}));
            break;
          }
          case 'pump.updated':
            setPumpRevisions(old=>({...old,[message.id]:(old[message.id]??0)+1}));
            break;
          case 'resync.required':
            resync=true;
            ws.close();
            break;
        }
      };
      ws.onclose=event=>{
        clearTimeout(priceRetry);
        if(stopped||socket.current!==ws) return;
        setConnection('Связь прервана');
        chartKey.current='';
        if(resync) retry=setTimeout(()=>void load(),1000);
        else if(event.code===1008) {
          void api('session').then(()=>{if(!stopped)retry=setTimeout(connect,1500);}).catch(()=>{if(!stopped)onLogout();});
        } else retry=setTimeout(connect,1500);
      };
    };
    void load();
    return ()=>{stopped=true;bootstrapRequest.abort();clearTimeout(retry);clearTimeout(chartRefresh);socket.current?.close();};
  },[onLogout,receiveAlert,priceReceive,priceRefresh]);
  useEffect(()=>{
    const ws=socket.current;
    if(!ws||ws.readyState!==WebSocket.OPEN) return;
    const next=online+'|'+idsKey;
    if(chartKey.current===next) return;
    chartKey.current=next;
    chartDeltas.current=new Map();
    ws.send(JSON.stringify({type:'chart.subscribe',ids:activeIds.current,generation:++generation.current}));
  },[idsKey,online]);

  async function saveWorkspace(update:Partial<Workspace>) {
    if(!data) return;
    try{
      const workspace=await api<Bootstrap['workspace']>('workspace',mutation(csrf,'PUT',{
        expectedVersion:data.workspace.version,value:{...data.workspace.value,...update},
      }));
      setData(prev=>prev&&({...prev,workspace}));
      return workspace;
    }catch(e){setError((e as Error).message);}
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

  async function logout(){
    await api('logout',{method:'POST',headers:{'x-csrf-token':csrf}});
    onLogout();
  }
  function toggleRule(rule:RuleId) {
    const next=new Set(hiddenRules);
    if(!next.delete(rule)) next.add(rule);
    setHiddenRules(next);
    localStorage.setItem('kontur.hiddenRules',[...next].join(','));
  }
  useEffect(()=>{
    const open=(event:Event)=>{const id=(event as CustomEvent<string>).detail;setTab('watchlist');setWatchId(id);setDetail({id,frame:'3m',startLive:true});setSettingsOpen(false);};
    window.addEventListener('kontur.open-price-alert',open);
    return ()=>window.removeEventListener('kontur.open-price-alert',open);
  },[]);
  const notifications=<>{backgroundAlerts?<SignalNotifications alerts={signalAlerts} onOpen={()=>{
    setTab('screener');setDetail(undefined);closeSettings();
  }}/>:null}<PriceAlertNotifications onOpen={id=>{setTab('watchlist');setWatchId(id);setDetail({id,frame:'3m',startLive:true});closeSettings();}}/></>;
  return <DrawingProvider csrf={csrf}>{tab==='screener'&&!settingsOpen&&<ScreenerMarkerShortcut onToggle={toggleSignalMarkers}/>}
    <ChartFeedContext.Provider value={{sources:data?.sources??{},
    socketInterrupted:connection==='Связь прервана'}}><div className={'shell'+(tab==='screener'||tab==='market'?' shell-chart-tabs':'')}>
    <header className="top"><Brand/><nav aria-label="Разделы">{([
      ['screener','Скринер'],['market','Сетка'],['watchlist','Список наблюдения'],['listings','Листинги'],
    ] as const).map(([key,label])=><button key={key} className={tab===key?'active':''} aria-current={tab===key?'page':undefined}
      onClick={()=>{setTab(key);setDetail(undefined);}}>{label}</button>)}</nav>
      <div className="top-end"><span className={'live '+(connection==='В эфире'?'connected':'')}>{connection}</span>
        <button type="button" className="settings-toggle" data-tooltip="Настройки" aria-label="Настройки" aria-haspopup="dialog"
          onClick={()=>setSettingsOpen(true)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M10 3h4l.6 2.6 1.7 1 2.5-.8 2 3.4-1.9 1.8v2l1.9 1.8-2 3.4-2.5-.8-1.7 1L14 21h-4l-.6-2.6-1.7-1-2.5.8-2-3.4 1.9-1.8v-2L3.2 9.2l2-3.4 2.5.8 1.7-1L10 3Z"/>
            <circle cx="12" cy="12" r="3"/>
          </svg>
        </button>
      </div>
    </header>
    <main className={'content'+(tab==='watchlist'?' content-watchlist':tab==='market'?' content-market-grid':tab==='screener'?' content-screener':'')}>
      {tab==='screener'&&<div className="screener-toolbar" role="group" aria-label="Управление графиками скринера">
        <Timeframes value={frame} label="Таймфрейм скринера" onChange={next=>{setFrame(next);localStorage.setItem('kontur.chartFrame',next);}}/>
        <ChartZoomButton enabled={screenerZoom.enabled} onToggle={screenerZoom.toggle} shortcutsEnabled={!detail&&!settingsOpen}/>
        <div className="screener-end">
        <BtcGuardIndicator revision={data?.settings.version}/>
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
            onClick={()=>void saveWorkspace({size}).then(next=>{if(next)setGrid(size);})}>{size===4?'2×2':'3×3'}</button>)}</div>
        </div>
      </div>}
      {error&&<p className="error" role="alert">{error}</p>}
      {tab==='watchlist'&&<Watchlist selected={watchId} onSelect={setWatchId} chart={charts[watchId]} initialDepth={watchlistDepth}
        onOpen={(id,frame)=>setDetail({id,frame})}/>}
      {tab==='market'&&<MarketGrid market={market} charts={charts} shortcutsEnabled={!detail&&!settingsOpen}
        onOpen={(id,frame)=>setDetail({id,frame})} onOpenExpanded={(id,frame)=>setDetail({id,frame,expanded:true})}/>}
      {tab==='listings'&&<Listings/>}
      {tab==='screener'&&(
        visible.length?<section className={'tiles grid-'+grid} aria-label="Графики инструментов" ref={screenerLayout.ref} style={screenerLayout.style}>{visiblePage.map(id=>{
          const s=signalsByInstrument.get(id);
          const chart=charts[id];
          const markers=[...(chart?.signals??[]),...recent.filter(x=>x.instrumentId===id)];
          const unique=[...new Map(markers.map(x=>[x.id,x])).values()];
          const highlight=signalAlerts.highlights.get(id);
          const alertColor=highlight&&signalAlerts.preferences.color;
          return <article className="signal-card" data-testid="signal-card" data-signal-color={alertColor}
            aria-label={alertColor?'Новый сигнал '+symbol(id):undefined} key={id}>
            <SignalCardHeader identity={<><CopyTicker className="ticker" symbol={symbol(id)}/>
              <span className="exchange">{exchangeName(id)}</span></>}
              label={s?labels[s.ruleId]+(s.ruleId==='volume'?' ×'+number(s.evidence.multiple)+' · '+number(s.evidence.turnover)+' USDT':
                s.ruleId==='liq'?' · '+number(s.evidence.total)+' USDT':' · '+number(s.evidence.percent)+'%'):undefined}
              onOpen={()=>{if(s)setDetail({id,signal:s,frame});}}
              actions={<>{s&&<time>{timestamp.format(s.marketAt)}</time>}
                <button onClick={()=>pin(id)} data-tooltip={pins.includes(id)?'Открепить':'Закрепить'} aria-label={pins.includes(id)?'Открепить '+symbol(id):'Закрепить '+symbol(id)}>
                  {pins.includes(id)?'◆':'◇'}</button>
                <ChartOpenButtons label={'Развернуть график '+symbol(id)} onOpen={()=>setDetail({id,frame})}
                  onOpenExpanded={()=>setDetail({id,frame,expanded:true})}/>
              </>}/>
            <ScreenerChart key={frame} id={id} chart={chart} signals={unique} hiddenRules={hiddenRules} frame={frame}
              cardDepth={cardDepth} showSignalMarkers={signalMarkers} sharedZoom={screenerZoom.forChart(id)}/>
            <CardMetrics id={id} count={s?.count24h} status={chart?.status}/>
            {highlight&&<SignalAlertRing key={highlight.seq} startedAt={highlight.startedAt}/>}
          </article>;
        })}</section>:<section className="empty"><div className="waiting-icon" aria-hidden="true">⌁</div>
          <h2>{data?(hiddenRules.size?'Нет сигналов по выбранным правилам':'Сигналов пока нет'):'Загружаю скринер'}</h2>
          <p>{data?(hiddenRules.size?'Включите нужные сигналы в разделе «Настройки → Сигналы».':'Карточки появятся, когда инструмент пересечёт порог.'):'Получаю последние события и состояние источников.'}</p></section>)}
      {tab==='screener'&&visible.length>0&&screenerLayout.compact&&<ChartPages label="Страницы скринера" page={currentScreenerPage} pageCount={screenerPages} onChange={setScreenerPage}/>}
    </main>
    {detail&&(detail.expanded?<ExpandedInstrument key={detail.id+'|'+(detail.signal?.id??'live')}
      id={detail.id} signal={detail.signal} chart={charts[detail.id]} initialDepth={watchlistDepth}
      onClose={()=>setDetail(undefined)}
      onOpenSingle={(id,frame,historical)=>setDetail({id,frame,signal:detail.signal,startLive:!historical})}>{notifications}</ExpandedInstrument>:
    <InstrumentPanel key={detail.id+'|'+(detail.signal?.id??'live')} id={detail.id} signal={detail.signal} chart={charts[detail.id]} initialFrame={detail.frame}
      initialDepth={watchlistDepth}
      startLive={detail.startLive} hiddenRules={tab==='screener'?hiddenRules:undefined}
      showSignalMarkers={tab==='screener'?signalMarkers:tab!=='watchlist'}
      revision={detail.signal?pumpRevisions[detail.signal.id]??0:0} onClose={()=>setDetail(undefined)}/>)}
    {settingsOpen&&<Settings initial={data?.settings} csrf={csrf} signalAlerts={signalAlerts}
      onClose={closeSettings} onLogout={logout}
        onSaved={settings=>setData(prev=>prev&&({...prev,settings}))} hiddenRules={hiddenRules} onToggleRule={toggleRule}
        exchangeSelection={<div className="settings-exchanges">
          <h3>Биржи скринера</h3>
          <div className="segment" role="group" aria-label="Биржи скринера">{exchangeOptions.map(([id,label])=>
            <button type="button" key={id} aria-pressed={filter===id} onClick={()=>{
              if(id!==filter)void saveWorkspace({exchanges:id==='all'?['binance','bybit']:[id]});
            }}>{label}</button>)}</div>
          <h3>Биржи сетки</h3>
          <div className="segment" role="group" aria-label="Биржи сетки">{exchangeOptions.map(([id,label])=>
            <button type="button" key={id} aria-pressed={marketVenue===id} onClick={()=>{
              if(id!==marketVenue)void saveWorkspace({marketExchanges:id==='all'?['binance','bybit']:[id]});
            }}>{label}</button>)}</div>
        </div>}
        chartControls={<>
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
            <div className="pin-list">{pins.map((id,i)=><div key={id}><button type="button" onClick={()=>pin(id)}>Убрать {symbol(id)} · {exchangeName(id)}</button>
              {i>0&&<button type="button" onClick={()=>movePin(id)} aria-label={'Переместить выше '+symbol(id)}>↑</button>}</div>)}</div>
            <div className="pin-list">{matches.filter(({value})=>!pins.includes(value.id)).slice(0,12).map(({value,status})=><button type="button" key={value.id}
              onClick={()=>pin(value.id)}>+ {value.symbol} · {exchangeName(value.id)}{status==='trading'?'':' · архив'}</button>)}</div>
          </section>}
        </>}>{notifications}</Settings>}
    {!settingsOpen&&!detail?.expanded&&notifications}
  </div></ChartFeedContext.Provider></DrawingProvider>;
}
function App() {
  const [session,setSession]=useState<string|null|undefined>(undefined);
  const logout=useRef(()=>setSession(null));
  useEffect(()=>{void api<{csrf:string}>('session').then(x=>setSession(x.csrf)).catch(()=>setSession(null));},[]);
  if(session===undefined) return <main className="login-page"><Brand/></main>;
  return session?<PriceAlertsProvider csrf={session}><Dashboard csrf={session} onLogout={logout.current}/></PriceAlertsProvider>:<Login onLogin={setSession}/>;
}
createRoot(document.getElementById('root')!).render(<ThemeProvider><TooltipProvider><App/></TooltipProvider></ThemeProvider>);

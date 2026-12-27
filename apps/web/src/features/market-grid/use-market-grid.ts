import {exchanges,exchangeNames} from '../../../../../packages/contracts/src/exchanges.ts';
import {useVisibleEffect} from '../../visible-effect.ts';
import {withTimeout} from '../../request-signal.ts';
import {storage} from '../../storage.ts';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {Exchange,WatchlistRow} from '../../../../../packages/contracts/src/market.ts';
import {chartFrames} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {api} from '../../api.ts';
import {useSharedChartZoom} from '../chart/SharedZoom.tsx';
import {useChartGridLayout} from '../chart/use-chart-grid-layout.ts';
import {useFavorites} from '../watchlist/Favorites.tsx';

const pageSize=9;
const maxPages=3;
export const rankings={
  gain:{label:'Рост цены',metric:'priceChange24h',title:'Наибольший рост цены за 24 часа'},
  loss:{label:'Падение цены',metric:'priceChange24h',title:'Наибольшее падение цены за 24 часа'},
  volatility:{label:'Волатильность',metric:'volatility24h',title:'Диапазон цены за 24 часа относительно минимума'},
  natr:{label:'NATR',metric:'natr5m',title:'Нормализованный ATR, период 14, таймфрейм 5 минут'},
  flags:{label:'Флажки',title:'Все отмеченные инструменты с обеих бирж в порядке добавления'},
} as const;
export type Ranking=keyof typeof rankings;
type Venue=Exchange|'all';
type Snapshot={rows?:WatchlistRow[];at?:number;failed?:boolean};
const marketKey='kontur.watch.natrMarket';
export type WatchFeed={
  snapshots:Partial<Record<Exchange,Snapshot>>;
  publish:(exchange:Exchange,rows:WatchlistRow[])=>void;
  market:boolean;setScan:(enabled:boolean)=>void;
};

export function useMarketGrid(active:boolean,venue:Venue,initialDepth:number,railOpen=false) {
  const [ranking,setRanking]=useState<Ranking>('gain');
  const favorites=useFavorites();
  const [choice,setChoice]=useState(()=>storage.getItem(marketKey));
  const setScan=(enabled:boolean)=>{setChoice(String(enabled));storage.setItem(marketKey,String(enabled));};
  const scan=ranking==='natr'&&choice==='true'&&import.meta.env.MODE!=='browser';
  const visible=useRef<string[]>([]);
  const [page,setPage]=useState(1);
  const layout=useChartGridLayout(9);
  useEffect(()=>setPage(1),[layout.capacity]);
  useEffect(()=>setPage(1),[venue]);
  const chartZoom=useSharedChartZoom(initialDepth);
  const [frame,setFrame]=useState<ChartFrame>(()=>chartFrames.find(frame=>frame===storage.getItem('kontur.marketGrid.frame'))??'5m');
  const [received,setSnapshots]=useState<Partial<Record<Exchange,Snapshot>>>({});
  const publish=useCallback((exchange:Exchange,rows:WatchlistRow[])=>{
    const at=Date.now();
    setSnapshots(prev=>({...prev,[exchange]:{rows,at}}));
  },[]);
  const snapshots=useMemo(()=>{
    // Reuse a recently loaded catalogue on tab changes, without reviving expired NATR.
    const current={...received},now=Date.now();
    for(const exchange of exchanges){
      const s=current[exchange];
      if(!s?.at)continue;
      if(now-s.at>15*60000)delete current[exchange];
      else if(s.rows?.some(r=>r.natrAsOf&&now-r.natrAsOf>15*60000)){
        current[exchange]={...s,rows:s.rows.map(r=>r.natrAsOf&&now-r.natrAsOf>15*60000?{...r,natr5m:null,natrAsOf:undefined}:r)};
      }
    }
    return current;
  },[received,active,railOpen]);
  const flagVenues=useMemo(()=>exchanges.filter(exchange=>favorites.some(id=>id.startsWith(exchange+':'))),[favorites]);
  const scope=ranking!=='flags'?venue:flagVenues.length>1?'all':flagVenues[0];
  const selected=useMemo(()=>scope==='all'?exchanges:scope?[scope]:[],[scope]);
  const source=railOpen?exchanges:selected;
  const interval=ranking==='natr'?8000:15000;
  useVisibleEffect(()=>{
    if(!source.length||(!active&&!railOpen)) return;
    const controller=new AbortController();
    const timers=new Map<Exchange,ReturnType<typeof setTimeout>>();
    async function refresh(exchange:Exchange) {
      try{
        const shown=active&&(scope==='all'||exchange===scope);
        const priority=shown?visible.current.filter(id=>id.startsWith(exchange+':')).join(','):'';
        const params=new URLSearchParams({exchange,priority,natr:shown&&scan?'market':'visible'});
        const rows=await api<WatchlistRow[]>('watchlist?'+params,{signal:withTimeout(controller.signal,12000)});
        if(!controller.signal.aborted) publish(exchange,rows);
      }catch{
        if(!controller.signal.aborted) setSnapshots(prev=>({...prev,[exchange]:{...prev[exchange],failed:true}}));
      }
      if(!controller.signal.aborted)timers.set(exchange,setTimeout(()=>void refresh(exchange),interval));
    }
    for(const exchange of source)void refresh(exchange);
    return ()=>{controller.abort();for(const timer of timers.values())clearTimeout(timer);};
  },[active,railOpen,source,interval,scope,scan,publish]);
  const catalog=useMemo(()=>railOpen?exchanges.flatMap(exchange=>snapshots[exchange]?.rows??[]):[],[railOpen,snapshots]);
  const catalogLoading=exchanges.some(exchange=>!snapshots[exchange]);
  const catalogFailed=exchanges.some(exchange=>snapshots[exchange]?.failed);
  const roster=useMemo(()=>selected.flatMap(exchange=>snapshots[exchange]?.rows??[]),[selected,snapshots]);
  const natrCount=roster.filter(row=>row.natr5m!==null).length;
  const ranked=useMemo(()=>{
    if(ranking==='flags'){
      const byId=new Map(roster.map(row=>[row.id,row]));
      // Unlike market rankings, flags belong to an exact contract and have no top-27 cutoff.
      return [...new Set(favorites)].flatMap(id=>byId.get(id)??[]);
    }
    const {metric}=rankings[ranking];
    const direction=ranking==='loss'?1:-1;
    const ordered=roster.filter(row=>{
      const value=row[metric];
      return value!==null&&(ranking==='gain'?value>0:ranking==='loss'?value<0:true);
    }).sort((a,b)=>direction*(a[metric]!-b[metric]!)||a.id.localeCompare(b.id));
    const tickers=new Set<string>();
    const unique:WatchlistRow[]=[];
    for(const row of ordered) {
      if(tickers.has(row.symbol)) continue;
      tickers.add(row.symbol);
      unique.push(row);
      if(unique.length===pageSize*maxPages) break;
    }
    return unique;
  },[roster,ranking,favorites]);
  const pageCount=Math.max(1,Math.ceil(ranked.length/layout.capacity));
  const currentPage=Math.min(page,pageCount);
  const leaders=ranked.slice((currentPage-1)*layout.capacity,currentPage*layout.capacity);
  visible.current=leaders.map(row=>row.id);
  useEffect(()=>setPage(previous=>Math.min(previous,pageCount)),[pageCount]);
  const dates=selected.flatMap(exchange=>snapshots[exchange]?.at??[]);
  const updatedAt=dates.length>0?Math.min(...dates):undefined;
  const pending=selected.some(exchange=>!snapshots[exchange]);
  const failed=selected.filter(exchange=>snapshots[exchange]?.failed).map(exchange=>exchangeNames[exchange]);
  return {catalog,catalogLoading,catalogFailed,venue,ranking,frame,page:currentPage,pageCount,leaders,pending,failed,updatedAt,natrCount,total:roster.length,
    flagCount:favorites.length,
    chartZoom,layout,roster,scan,setScan,
    watchFeed:{snapshots,publish,market:import.meta.env.MODE!=='browser'&&choice!=='false',setScan},
    changeRanking:(next:Ranking)=>{
      if(next===ranking) return;
      setRanking(next);
      setPage(1);
    },
    changePage:(next:number)=>{
      if(next===currentPage) return;
      setPage(next);
      window.scrollTo(0,0);
    },
    changeFrame:(next:ChartFrame)=>{
      setFrame(next);
      storage.setItem('kontur.marketGrid.frame',next);
    },
  };
}

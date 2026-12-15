import {exchanges,exchangeNames} from '../../../../../packages/contracts/src/exchanges.ts';
import {useVisibleEffect} from '../../visible-effect.ts';
import {storage} from '../../storage.ts';
import {useEffect,useMemo,useState} from 'react';
import type {Exchange,WatchlistRow} from '../../../../../packages/contracts/src/market.ts';
import {chartFrames} from '../../../../../packages/contracts/src/time.ts';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {api} from '../../api.ts';
import {useSharedChartZoom} from '../chart/SharedZoom.tsx';
import {useChartGridLayout} from '../chart/use-chart-grid-layout.ts';

const pageSize=9;
const maxPages=3;
export const rankings={
  gain:{label:'Рост цены',metric:'priceChange24h',title:'Наибольший рост цены за 24 часа'},
  loss:{label:'Падение цены',metric:'priceChange24h',title:'Наибольшее падение цены за 24 часа'},
  volatility:{label:'Волатильность',metric:'volatility24h',title:'Диапазон цены за 24 часа относительно минимума'},
  natr:{label:'NATR',metric:'natr5m',title:'Нормализованный ATR, период 14, таймфрейм 5 минут'},
} as const;
export type Ranking=keyof typeof rankings;
type Venue=Exchange|'all';
type Snapshot={rows?:WatchlistRow[];at?:number;failed?:boolean};

export function useMarketGrid(active:boolean,venue:Venue,initialDepth:number,railOpen=false) {
  const [ranking,setRanking]=useState<Ranking>('gain');
  const [page,setPage]=useState(1);
  const layout=useChartGridLayout(9);
  useEffect(()=>setPage(1),[layout.capacity]);
  useEffect(()=>setPage(1),[venue]);
  const chartZoom=useSharedChartZoom(initialDepth);
  const [frame,setFrame]=useState<ChartFrame>(()=>chartFrames.find(frame=>frame===storage.getItem('kontur.marketGrid.frame'))??'5m');
  const [snapshots,setSnapshots]=useState<Partial<Record<Exchange,Snapshot>>>({});
  const selected=venue==='all'?exchanges:[venue];
  const source=railOpen?'all':venue;
  const interval=ranking==='natr'?8000:15000;
  useVisibleEffect(()=>{
    if(!active&&!railOpen) return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function refresh() {
      await Promise.all((source==='all'?exchanges:[source]).map(async exchange=>{
        try{
          const rows=await api<WatchlistRow[]>('watchlist?exchange='+exchange,{signal:controller.signal});
          if(!controller.signal.aborted) setSnapshots(prev=>({...prev,[exchange]:{rows,at:Date.now()}}));
        }catch{
          if(!controller.signal.aborted) setSnapshots(prev=>({...prev,[exchange]:{...prev[exchange],failed:true}}));
        }
      }));
      if(!controller.signal.aborted) timer=setTimeout(()=>void refresh(),interval);
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[active,railOpen,source,interval]);
  const catalog=useMemo(()=>railOpen?exchanges.flatMap(exchange=>snapshots[exchange]?.rows??[]):[],[railOpen,snapshots]);
  const catalogLoading=exchanges.some(exchange=>!snapshots[exchange]);
  const catalogFailed=exchanges.some(exchange=>snapshots[exchange]?.failed);
  const roster=useMemo(()=>(venue==='all'?exchanges:[venue]).flatMap(exchange=>snapshots[exchange]?.rows??[]),[venue,snapshots]);
  const natrCount=roster.filter(row=>row.natr5m!==null).length;
  const ranked=useMemo(()=>{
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
  },[roster,ranking]);
  const pageCount=Math.max(1,Math.ceil(ranked.length/layout.capacity));
  const currentPage=Math.min(page,pageCount);
  const leaders=ranked.slice((currentPage-1)*layout.capacity,currentPage*layout.capacity);
  useEffect(()=>setPage(previous=>Math.min(previous,pageCount)),[pageCount]);
  const dates=selected.flatMap(exchange=>snapshots[exchange]?.at??[]);
  const updatedAt=dates.length>0?Math.min(...dates):undefined;
  const pending=selected.some(exchange=>!snapshots[exchange]);
  const failed=selected.filter(exchange=>snapshots[exchange]?.failed).map(exchange=>exchangeNames[exchange]);
  return {catalog,catalogLoading,catalogFailed,venue,ranking,frame,page:currentPage,pageCount,leaders,pending,failed,updatedAt,natrCount,total:roster.length,
    chartZoom,layout,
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

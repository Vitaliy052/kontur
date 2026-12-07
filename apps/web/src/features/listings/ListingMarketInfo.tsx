import {useEffect,useState} from 'react';
import type {Listing} from '../../../../server/src/listings/store.ts';

type Row={id:string;symbol:string;exchange:string;priceChange24h:number|null;turnover24h:string|null};
const percent=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const volume=new Intl.NumberFormat('ru-RU',{notation:'compact',maximumFractionDigits:1});
export function ListingMarketInfo({item}:{item:Listing}) {
  const [snapshot,setSnapshot]=useState<{exchange:string;rows:Row[]}|null>(null);
  useEffect(()=>{
    if(item.market!=='perpetual'||!['binance','bybit'].includes(item.exchange))return;
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{
      try {const response=await fetch('/api/watchlist?exchange='+item.exchange,{signal:controller.signal});if(response.ok){const rows=await response.json();if(!controller.signal.aborted&&Array.isArray(rows))setSnapshot({exchange:item.exchange,rows});}}
      catch {/* The listing remains useful when live market data is unavailable. */}
      if(!controller.signal.aborted)timer=setTimeout(()=>void load(),60_000);
    };void load();return ()=>{controller.abort();clearTimeout(timer);};
  },[item.exchange,item.market]);
  const row=['binance','bybit'].includes(item.exchange)&&item.market==='perpetual'&&snapshot?.exchange===item.exchange?snapshot.rows.find(row=>row.symbol===item.symbol&&row.exchange===item.exchange&&row.id===`${item.exchange}:usdt-perp:${item.symbol}`):undefined;
  return row?<div className="listing-market-info">
    <p className="listing-trading">Доступен для торговли</p><dl>
      <div><dt>Изменение за 24 ч</dt><dd className={(row.priceChange24h??0)>0?'positive':(row.priceChange24h??0)<0?'negative':undefined}>{row.priceChange24h==null?'—':percent.format(row.priceChange24h)+'%'}</dd></div>
      <div><dt>Оборот за 24 ч</dt><dd>{row.turnover24h==null?'—':volume.format(Number(row.turnover24h))+' USDT'}</dd></div>
    </dl>
  </div>:null;
}

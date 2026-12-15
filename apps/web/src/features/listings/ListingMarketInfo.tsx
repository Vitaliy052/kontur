import {instrumentId,type InstrumentQuote} from '../../../../../packages/contracts/src/market.ts';
import {isExchange} from '../../../../../packages/contracts/src/exchanges.ts';
import {instrumentQuote} from '../../api.ts';
import {useVisibleEffect} from '../../visible-effect.ts';
import {useState} from 'react';
import type {Listing} from '../../../../../packages/contracts/src/listings.ts';

const percent=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const volume=new Intl.NumberFormat('ru-RU',{notation:'compact',maximumFractionDigits:1});
export function ListingMarketInfo({item}:{item:Listing}) {
  const id=item.market==='perpetual'&&isExchange(item.exchange)?instrumentId(item.exchange,item.symbol):undefined;
  const [snapshot,setSnapshot]=useState<InstrumentQuote>();
  useVisibleEffect(()=>{
    if(!id)return;
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{
      try {
        const value=await instrumentQuote(id,controller.signal);
        if(!controller.signal.aborted&&value.id===id)setSnapshot(value);
      }
      catch {/* The listing remains useful when live market data is unavailable. */}
      if(!controller.signal.aborted)timer=setTimeout(()=>void load(),60_000);
    };void load();return ()=>{controller.abort();clearTimeout(timer);};
  },[id]);
  const row=snapshot?.status==='trading'&&snapshot.id===id?snapshot:undefined;
  return row?<div className="listing-market-info">
    <p className="listing-trading">Доступен для торговли</p><dl>
      <div><dt>Изменение за 24 ч</dt><dd className={(row.priceChange24h??0)>0?'positive':(row.priceChange24h??0)<0?'negative':undefined}>{row.priceChange24h==null?'—':percent.format(row.priceChange24h)+'%'}</dd></div>
      <div><dt>Оборот за 24 ч</dt><dd>{row.turnover24h==null?'—':volume.format(Number(row.turnover24h))+' USDT'}</dd></div>
    </dl>
  </div>:null;
}

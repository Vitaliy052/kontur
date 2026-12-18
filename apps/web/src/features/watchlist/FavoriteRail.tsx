import {useEffect,useMemo,useState} from 'react';
import {exchangeName,instrumentExchange} from '../../../../../packages/contracts/src/exchanges.ts';
import {instrumentSchema,type WatchlistRow} from '../../../../../packages/contracts/src/market.ts';
import {normalizeSymbolQuery} from '../../../../../packages/contracts/src/symbols.ts';
import {Icon} from '../../components/Icon.tsx';
import {useVisibleEffect} from '../../visible-effect.ts';
import {useChartVisibility} from '../chart/chart-loading.ts';
import {fetchChartArchive} from '../chart/chart-data.ts';
import type {Chart} from '../../../../../packages/contracts/src/wire.ts';
import {FavoriteButton,useFavorites} from './Favorites.tsx';

const changeFormat=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
const priceFormat=new Intl.NumberFormat('ru-RU',{maximumSignificantDigits:8});
export function FavoritesToggle({open,toggle}:{open:boolean;toggle:()=>void}){
  const count=useFavorites().length;
  return <button type="button" className="rail-toggle" aria-label="Избранное" aria-controls="rail"
    aria-expanded={open} onClick={toggle} data-tooltip={open?'Свернуть избранное':'Показать избранное'}>
    <Icon name="side"/><span>Избранное</span><b>{count}</b>
  </button>;
}

// Only request mini charts for visible favorites. Search results use the market snapshot alone.
function Quote({id,change,enabled,live}:{id:string;change?:number|null;enabled:boolean;live:boolean}){
  const [chart,setChart]=useState<Chart>();
  useVisibleEffect(()=>{
    if(!enabled)return;
    const controller=new AbortController();
    const {signal}=controller;
    async function refresh(){
      try{
        const data=await fetchChartArchive(id,undefined,signal,'5m',undefined,68,false,undefined,live?'mini':'local');
        if(!signal.aborted)setChart(data);
      }catch{/* Keep the last snapshot on a temporary failure. */}
      if(!signal.aborted)timer=setTimeout(refresh,30_000);
    }
    let timer=setTimeout(refresh,350);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[enabled,id,live]);
  const values=chart?.bars.slice(-68).map(bar=>Number(bar.close))??[];
  const min=Math.min(...values),range=Math.max(...values)-min;
  const line=values.map((p,i)=>(67*i/Math.max(1,values.length-1))+','+(range?28-(p-min)*25/range:15)).join(' ');
  const tone=change==null||!change?'':change>0?'rise':'fall';
  return <>
    {values.length>1&&<svg className={'spark '+tone} viewBox="0 0 67 31" aria-hidden="true">
      <polygon points={'0,31 '+line+' 67,31'} fill="currentColor" opacity=".09"/>
      <polyline points={line} fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.25"/></svg>}
    <span className="pair-quote" title={live?'Обновление раз в 30 с':values.length?'Последние локальные данные':'В памяти нет свечей 5м. Откройте график или включите обновление мини-графиков.'}>
      <b>{values.length?priceFormat.format(values.at(-1)!):'—'}</b>
      <span className={tone}>{change==null?'—':changeFormat.format(change)+'%'}</span>
    </span>
  </>;
}

function RailRow({id,change,searching,open,onMark,live}:{id:string;change?:number|null;searching:boolean;open:()=>void;onMark:(id:string)=>void;live:boolean}){
  const {visible,observe}=useChartVisibility();
  const symbol=id.split(':')[2];
  return <div ref={observe} className="rail-row">
    <button type="button" onClick={open} aria-label={'Открыть '+symbol+' · '+exchangeName(id)}
      title={symbol+' · '+exchangeName(id)+(searching?' · изменение за 24 ч':' · цена и изменение за 24 ч')}>
      <span><strong>{symbol}</strong><span className={'venue '+instrumentExchange(id)}>{exchangeName(id)}</span></span>
      {searching?<span className="pair-quote">{change==null?'—':changeFormat.format(change)+'%'}</span>:
        <Quote id={id} change={change} enabled={visible} live={live}/>}
    </button>
    <FavoriteButton id={id} onMark={onMark}/>
  </div>;
}

export function FavoriteRail({visible,close,open,onMark,catalog,loading,failed,blocked}:{
  visible:boolean;close:()=>void;open:(id:string,ids:string[])=>void;onMark:(id:string)=>void;
  catalog:WatchlistRow[];loading:boolean;failed:boolean;blocked:boolean;
}){
  const favorites=useFavorites();
  const [query,search]=useState('');
  const [add,setAdd]=useState(false);
  const [limit,setLimit]=useState(40);
  const [live,setLive]=useState(import.meta.env?.MODE==='browser');
  const rows=useMemo(()=>new Map(catalog.map(row=>[row.id,row])),[catalog]);
  const list=useMemo(()=>(add?[...rows.keys()]:favorites.filter(id=>instrumentSchema.safeParse(id).success))
    .filter(id=>id.split(':')[2].includes(query)),[add,rows,favorites,query]);
  useEffect(()=>{
    if(!visible){search('');setAdd(false);setLimit(40);setLive(import.meta.env?.MODE==='browser');return;}
    if(blocked)return;
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||document.querySelector(':popover-open,dialog[open]'))return;
      if(query)search('');else if(add)setAdd(false);else close();
    };
    document.addEventListener('keydown',escape);
    return ()=>document.removeEventListener('keydown',escape);
  },[visible,blocked,query,add,close]);
  return <>
    {visible&&<button type="button" className="rail-veil" aria-label="Закрыть панель" onClick={close}/>}
    <aside id="rail" aria-label="Быстрый доступ" inert={!visible}>
      {visible&&<div className="rail-body">
        <header><Icon name="star"/><strong>Избранное</strong><span>{favorites.length}</span>
          <button type="button" className="icon-btn" onClick={close} aria-label="Свернуть избранное"><Icon name="side"/></button></header>
        <div className="rail-search"><Icon name="search" size={15}/><input aria-label="Поиск по монетам" value={query}
          onChange={e=>{search(normalizeSymbolQuery(e.target.value));setLimit(40);}} placeholder={add?'Найти монету':'Поиск в избранном'}/>
          {query&&<button className="icon-btn" aria-label="Очистить" onClick={()=>search('')}><Icon name="close" size={14}/></button>}</div>
        {!add&&import.meta.env?.MODE!=='browser'&&<label className="rail-refresh">
          <input type="checkbox" checked={live} onChange={event=>setLive(event.target.checked)}/> Обновлять мини-графики с биржи
        </label>}
        <div className="rail-rows" key={String(add)+query}>
          {add&&<div className="subtle">Все инструменты · изменение за 24 ч</div>}
          {failed&&<p className="subtle" role="status">Часть данных временно недоступна</p>}
          {list.slice(0,limit).map(id=><RailRow key={id} id={id} live={live} change={rows.get(id)?.priceChange24h} searching={add}
            open={()=>open(id,list)} onMark={onMark}/>)}
          {list.length>limit&&<button className="rail-add" onClick={()=>setLimit(limit+40)}>Показать ещё</button>}
          {!list.length&&<p className="subtle">{add&&loading?'Загружаю рынок…':query||add?'Совпадений нет':'Отметьте нужные монеты флажком на графике.'}</p>}
        </div>
        <button className="rail-add" onClick={()=>{setAdd(!add);search('');setLimit(40);}}>
          <Icon name={add?'left':'plus'}/>{add?'К избранному':'Добавить монету'}</button>
      </div>}
    </aside>
  </>;
}

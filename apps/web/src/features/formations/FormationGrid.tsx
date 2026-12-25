import {useMemo,useState} from 'react';
import {exchangeName} from '../../../../../packages/contracts/src/exchanges.ts';
import type {Stage,TrendStage} from '../../../../../packages/contracts/src/formations.ts';
import {CopyTicker} from '../../components/CopyTicker.tsx';
import {FormationPlot} from './FormationPlot.tsx';
import {ChartZoomButton,useSharedChartZoom} from '../chart/SharedZoom.tsx';
import {storage} from '../../storage.ts';
import {useLayout} from '../chart/Layouts.tsx';
import {ChartOpenButtons} from '../chart/ChartOpenButtons.tsx';
import {ChartPages} from '../chart/ChartPages.tsx';
import {useChartGridLayout} from '../chart/use-chart-grid-layout.ts';
import {useFormationBars,useFormations} from './use-formations.ts';
import {trendBars,type FormationView} from './formation-overlay.ts';
import {matches,matchesTrend,useFilters} from './filters.ts';
import './formations.css';

const number=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const phases={early:'Старт',active:'В движении',pullback:'Откат',pause:'Пауза'};
const priority={early:0,active:0,pullback:1,pause:2};
const modeKey='kontur.formations.mode';

export function FormationGrid({active,onMark,onOpen,onSettings}:{
  active:boolean;onMark:(id:string)=>void;onOpen:(view:FormationView,expanded:boolean)=>void;onSettings:()=>void;
}){
  const filters=useFilters();
  const {list,error}=useFormations(active,filters);
  const [trending,setTrending]=useState(()=>storage.getItem(modeKey)!=='lines');
  const [phase,setPhase]=useState<TrendStage|'all'>('all');
  const [stage,setStage]=useState<Stage>('formed');
  const [slots,setSlots]=useState<4|9>(()=>storage.getItem('kontur.formations.slots')==='9'?9:4);
  const depth=useLayout().settings.formationDepths[slots];
  const zoom=useSharedChartZoom(depth??slots);
  const layout=useChartGridLayout(slots);
  const [page,setPage]=useState(1);
  const filtered=list?.items.filter(item=>matches(item,filters))??[];
  const trends=(list?.trends??[]).filter(item=>matchesTrend(item,filters));
  const items=trending?trends.filter(t=>phase==='all'||t.stage===phase)
    .sort((a,b)=>priority[a.stage]-priority[b.stage]||Math.abs(b.move)-Math.abs(a.move)||a.id.localeCompare(b.id)):
    filtered.filter(item=>item.stage===stage);
  const pages=Math.max(1,Math.ceil(items.length/layout.capacity)),current=Math.min(page,pages);
  const visible=items.slice((current-1)*layout.capacity,current*layout.capacity);
  const ids=[...new Set(visible.map(item=>item.instrument))].sort().join(',');
  const {bars:minutes,failed}=useFormationBars(active&&!error,ids);
  const bars=useMemo(()=>trending?Object.fromEntries(Object.entries(minutes).map(([id,data])=>[id,trendBars(data)])):minutes,[minutes,trending]);
  const counts=list?filters.venue==='all'?Object.values(list.coverage):[list.coverage[filters.venue]]:[];
  const sum=(key:keyof typeof counts[number])=>counts.reduce((s,c)=>s+(c[key]??0),0);
  const ready=sum('ready'),total=sum('total'),warming=ready<total;
  const hasCandidates=trending?list?.trends?.some(t=>phase==='all'||t.stage===phase):list?.items.some(item=>item.stage===stage);
  const empty=error?'Не удалось обновить формации. Повторяю запрос…':!list?'Загружаю формации…':
    !list.enabled?'Поиск формаций отключён':!total?'Ожидаю подписки на инструменты':
    hasCandidates?'Нет совпадений по заданным фильтрам':
    trending&&phase!=='all'?'Нет трендов на стадии «'+phases[phase]+'»':
    trending&&ready?'Сильных трендов пока нет':
    warming?'Прогрев минутных графиков':stage==='formed'?'Сформированных наклонных пока нет':'Подходов к третьему касанию пока нет';
  return <section className="market-grid formation-grid" aria-label={trending?'Тренды · 3 мин':'Наклонные · 1 мин'}>
    <div className="market-grid-controls obs-tools">
      <div className="segment" role="group" aria-label="Тип формации">
        {(['trends','lines'] as const).map(mode=><button key={mode} aria-pressed={trending===(mode==='trends')}
          onClick={()=>{storage.setItem(modeKey,mode);setTrending(mode==='trends');setPage(1);}}>
          {mode==='trends'?'Тренды':'Наклонные'} <b>{mode==='trends'?trends.length:filtered.length}</b></button>)}
      </div>
      {trending?<div className="segment trend-phases" role="group" aria-label="Стадия тренда">
        {(['all','early','active','pullback','pause'] as const).map(s=><button key={s} aria-pressed={s===phase}
          onClick={()=>{setPage(1);setPhase(s);}}>{s==='all'?'Все':phases[s]} {s!=='all'&&<b>{trends.filter(t=>t.stage===s).length}</b>}</button>)}
      </div>:<div className="segment" role="group" aria-label="Стадия наклонной">
        {(['formed','approach'] as const).map(s=><button key={s} aria-pressed={s===stage}
          onClick={()=>{setPage(1);setStage(s);}}>{s==='formed'?'Сформированы':'Формируются'} <b>{filtered.filter(f=>f.stage===s).length}</b></button>)}
      </div>}
      <div className="market-grid-chart-controls">
        <span className="formation-summary">{trending?'3м':'1м'}</span>
        <div className="segment" role="group" aria-label="Графиков на странице">
          {([4,9] as const).map(n=><button key={n} aria-pressed={slots===n} onClick={()=>{
            storage.setItem('kontur.formations.slots',String(n));setSlots(n);setPage(1);
          }}>{n}</button>)}
        </div>
        <ChartZoomButton enabled={zoom.enabled} onToggle={zoom.toggle} shortcutsEnabled={active}/>
        <button type="button" onClick={onSettings}>Фильтры</button>
      </div>
    </div>
    {list?.enabled&&<div className="formation-health" role="status">
      <span>{warming?'Прогрев':'Проверено'} · {ready} из {total}</span>
      {!!sum('illiquid')&&<span title="За последние 30 минут слишком много плоских свечей, разрывов или мало движения и оборота">Низкая активность · {sum('illiquid')}</span>}
      {list.localOnly&&<span>Локальный режим</span>}
      {!!sum('stale')&&<span>Нет свежих сделок · {sum('stale')}</span>}
      {!!sum('failed')&&<span>Ошибки истории · {sum('failed')}</span>}
      {failed&&<span className="error">Свечи не обновились, повторяю запрос…</span>}
      <span>{filters.venue==='all'?'Все биржи':filters.venue==='binance'?'Binance':'Bybit'} · {trending?
        (filters.direction==='all'?'Ход':filters.direction==='up'?'Рост':'Падение')+' ≥ '+number.format(filters.move)+'%':
        'До линии ≤ '+number.format(filters.distance)+'%'}</span>
    </div>}
    <div className="board-body">
      {!error&&visible.length?<div className="market-grid-plots" ref={layout.ref} style={layout.style}>
        {visible.map(item=>{
          const id=item.instrument,[venue,,ticker]=id.split(':'),data=bars[id];
          const open=(expanded:boolean)=>onOpen({item,bars:data},expanded);
          return <article className="market-grid-card" key={'line' in item?item.id:id}>
            <header><div className="market-grid-symbol"><h2><CopyTicker symbol={ticker}/></h2>
              <span className="exchange" data-venue={venue}>{exchangeName(id)}</span></div>
              {!!data?.length&&<ChartOpenButtons id={id} onMark={onMark} label={'Развернуть график '+ticker}
                onOpen={()=>open(false)} onOpenExpanded={()=>open(true)}/>}</header>
            {data?.length?<FormationPlot item={item} bars={data} depth={depth} zoom={zoom.forChart(item.id)} onExpand={()=>open(true)}/>:
              <div className="chart chart-placeholder">Загружаю свечи…</div>}
          </article>;
        })}
      </div>:<section className="empty market-grid-empty"><h2>{empty}</h2></section>}
    </div>
    {pages>1&&<ChartPages label="Страницы формаций" page={current} pageCount={pages} onChange={setPage}/>}
  </section>;
}

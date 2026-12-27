import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {exchangeName,type Exchange} from '../../../../../packages/contracts/src/exchanges.ts';
import {isSeconds,recentBinance,secondFrames,utcDay,type PlaybookFrame} from '../../../../../packages/contracts/src/playbook.ts';
import {useArchive} from './archive.ts';
import {usePracticeDrawings} from './practice.ts';
import {chartPriceFormat} from '../chart/chart-data.ts';
import {frameLabels} from '../chart/Timeframes.tsx';
import {Calendar,InstrumentPicker} from './Pickers.tsx';
import {DrawingWorkspace} from '../chart/DrawingTools.tsx';
import {Plot} from './Plot.tsx';
import {dateLabel,panTimeline,clamp,clockFor,count,follow,initialView,weekTargets,windowFor,zoomView} from './timeline.ts';
import './playbook.css';

const frames=[...(import.meta.env.MODE==='browser'?[]:secondFrames),'1m','3m','5m','15m','1h'] as const;
const frameLabel=(frame:PlaybookFrame)=>isSeconds(frame)?frame.slice(0,-1)+'с':frameLabels[frame];
function makeQuery(id:string,frame:PlaybookFrame,at?:number,fullDay=false){
  const now=Date.now();
  return {id,frame,fullDay,range:windowFor(frame,at,now,!fullDay&&recentBinance(id,at??now,now))};
}

const shortDate=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit'});
function WeekStrip({at,jump}:{at:number;jump:(target:number)=>void}){
  const today=utcDay(Date.now());
  const days=useMemo(()=>weekTargets(at,today),[at,today]);
  const time=clockFor(10000).format(at);
  return <div className="pb-week" role="group" aria-label="Последние семь завершённых суток">
    <span>7 дней</span>
    {days.map((target,i)=><button key={i} aria-pressed={target===at}
      title={'Открыть '+dateLabel.format(target)+' в '+time+' МСК'}
      onClick={()=>jump(target)}>{shortDate.format(target)}</button>)}
  </div>;
}

export default function Playbook({venue,active}:{venue:Exchange;active:boolean}){
  const [query,setQuery]=useState(()=>makeQuery(venue+':usdt-perp:BTCUSDT','1m'));
  const {id,frame,range}=query;
  const second=isSeconds(frame);
  const clock=clockFor(range.step);
  const drawings=usePracticeDrawings(id);
  const [position,setPosition]=useState(range.position);
  const [view,setView]=useState(()=>initialView(range.position));
  const [playing,setPlaying]=useState(false);
  const [speed,setSpeed]=useState(1);
  const [reset,setReset]=useState(0);
  const cursor=useRef(position);
  const index=Math.floor(position);
  const at=range.start+index*range.step;
  const {ready,barAt,turnover,floor,latest,buffered,exhausted,error,loading,retry,sample,tickSize,unpublished,
    aggregated,short}=useArchive(query,view,position,playing?speed:0);
  useEffect(()=>{
    if(!ready||!exhausted)return;
    if(cursor.current<floor){
      cursor.current=floor;setPosition(floor);
    }
    setView(v=>v.from<floor?{...v,from:floor}:v);
  },[ready,exhausted,floor]);
  const pause=useCallback(()=>{
    setPlaying(false);
    // Pause on a closed bar. A partially revealed next candle must disappear.
    const whole=Math.floor(cursor.current);
    cursor.current=whole;
    setPosition(whole);
    setView(v=>v.from>whole?{...v,from:whole}:v);
  },[]);
  function load(nextId=id,nextFrame=frame,target?:number,fullDay=query.fullDay&&isSeconds(nextFrame)){
    pause();
    const next=makeQuery(nextId,nextFrame,target,fullDay);
    setQuery(next);
    cursor.current=next.range.position;
    setPosition(cursor.current);
    const span=next.range.pageSize<480?clamp(next.range.pageSize*2,24,120):120;
    setView(span===120&&next.range.pageSize===480?initialView(cursor.current):
      {from:cursor.current-Math.round(span*.64),span});
  }
  useEffect(()=>{
    if(!active)pause();
    const hide=()=>{if(document.hidden)pause()};
    document.addEventListener('visibilitychange',hide);
    return ()=>document.removeEventListener('visibilitychange',hide);
  },[active,pause]);
  useEffect(()=>{
    if(!playing||!active)return;
    if((error&&cursor.current>=buffered)||cursor.current>=latest){setPlaying(false);return}
    if(cursor.current>=buffered)return;
    let last=performance.now(),request=0;
    function tick(now:number){
      const seconds=clamp(now-last,0,100)/1000;
      last=now;
      const next=Math.min(buffered,latest,cursor.current+seconds*speed);
      cursor.current=next;
      setPosition(next);
      setView(previous=>follow(previous,next,floor,latest));
      if(next>=latest||error&&next>=buffered)setPlaying(false);
      else if(next<buffered)request=requestAnimationFrame(tick);
    }
    request=requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(request);
  },[playing,speed,active,floor,latest,buffered,error]);

  function pan(from:number){
    const moved=panTimeline(view,from,cursor.current,floor,latest);
    cursor.current=moved.position;
    setPosition(moved.position);
    setView(moved.view);
  }
  function seek(n:number,track=false){
    pause();
    const next=clamp(n,floor,latest);
    cursor.current=next;setPosition(next);
    if(track)setView(v=>follow(v,next,floor,latest));
    else setView(v=>({...v,from:clamp(v.from,next-v.span,next)}));
  }
  function toggle(){
    if(!ready)return;
    if(playing){pause();return}
    if(index>=latest)seek(Math.floor(view.from),true);
    setPlaying(true);
  }
  function zoom(scale:number,anchor=.5){
    setView(v=>zoomView(v,v.span*scale,anchor,cursor.current,floor,latest));
  }
  const {format,precision}=useMemo(()=>{
    const digits=chartPriceFormat(sample?[sample]:[],tickSize).precision??2;
    return {precision:digits,format:new Intl.NumberFormat('ru-RU',{minimumFractionDigits:digits,maximumFractionDigits:digits}).format};
  },[sample,tickSize]);
  const last=barAt(index-1);
  const symbol=id.split(':')[2];
  return <section className="playbook" aria-label="Плэйбук" onKeyDown={e=>{
    if(!ready||!active||e.currentTarget.querySelector('[data-measuring]')||e.target instanceof HTMLInputElement||e.target instanceof HTMLSelectElement||e.altKey||e.ctrlKey||e.metaKey)return;
    if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
      e.preventDefault();seek(index+(e.key==='ArrowRight'?1:-1),true);
    }
    if(e.key===' '&&e.target instanceof HTMLCanvasElement){e.preventDefault();if(!e.repeat)toggle()}
    if(e.key==='+'||e.key==='-')zoom(e.key==='+' ? .8 : 1.25);
  }}>
    <div className="pb-tools">
      <InstrumentPicker id={id} pause={pause} select={next=>load(next,frame,at)}/>
      <div className="segment pb-frames" role="group" aria-label="Таймфрейм плэйбука">
        {frames.map(f=><button key={f} aria-pressed={frame===f} onClick={()=>{if(f!==frame)load(id,f,at)}}>{frameLabel(f)}</button>)}
      </div>
      <div className="pb-zoom">
        <button aria-label="Отдалить график" disabled={!ready||view.span>=count} onClick={()=>zoom(1.25)}>−</button>
        <button aria-label="Сбросить масштаб" disabled={!ready} onClick={()=>{setView(initialView(index,floor,latest));setReset(n=>n+1)}}>{Math.round(12000/view.span)}%</button>
        <button aria-label="Приблизить график" disabled={!ready||view.span<=24} onClick={()=>zoom(.8)}>+</button>
      </div>
      <Calendar at={at} seconds={second} pause={pause} jump={target=>load(id,frame,target)}/>
    </div>
    {second&&<WeekStrip at={at} jump={target=>load(id,frame,target,true)}/>}
    <div className="pb-stage">
      <div className="pb-info">
        <strong>{symbol}</strong><span>{exchangeName(id)} · {frameLabel(frame)}</span>
        {second&&ready&&<span className="pb-source" title={aggregated?
          'Binance объединяет сделки одной стороны по одной цене за 100 мс. Свечи построены по меткам времени биржи.':
          'По времени сделок биржи. Секунды без сделок остаются пустыми.'}>
          {aggregated?'Сгруппированные сделки Binance':'Архив сделок'}
        </span>}
        {ready&&<div className={'pb-prices '+(!last?'':+last.close>=+last.open?'rise':'fall')}>
          {(['open','high','low','close'] as const).map((field,i)=><span key={field}>
            <small>{['Откр','Макс','Мин','Закр'][i]}</small> {last?format(+last[field]):'—'}
          </span>)}
        </div>}
      </div>
      {ready?<DrawingWorkspace id={id} store={drawings} onDraw={pause}>
        {controls=><div className="pb-plot" data-drawing-chart>
          {controls.tools}
          <Plot key={reset} controls={controls} barAt={barAt} turnover={turnover} oldest={floor} latest={latest} range={range} view={view} position={position}
            pause={pause} pan={pan}
            seek={seek} zoom={zoom} format={format} precision={precision}/>
        </div>}
      </DrawingWorkspace>:
        <div className="pb-empty" role="status">
          {second&&!unpublished&&!error&&<span className="pb-download" aria-hidden="true"/>}
          {second&&<strong>{symbol} · {dateLabel.format(at).replace(' г.','')} · {clock.format(at)} МСК</strong>}
          {unpublished?'Биржа публикует сделки после завершения суток по UTC. Выберите одну из семи дат выше.':error||
            (short?'Загружаю сделки Binance за 4 минуты…':second?'Загружаю сделки за день и собираю свечи…':'Загружаю свечи…')}
          {error&&short&&<button onClick={()=>load(id,frame,at,true)}>Открыть архив за день</button>}
          {error&&query.fullDay&&recentBinance(id,at)&&
            <button onClick={()=>load(id,frame,at,false)}>Открыть через API Binance</button>}
          {error&&<button onClick={retry}>Повторить</button>}
          {second&&(unpublished||error)&&<button onClick={()=>load(id,frame,at-86400000)}>
            Открыть {dateLabel.format(at-86400000).replace(' г.','')} в {clock.format(at)}
          </button>}
        </div>}
    </div>
    <div className="pb-bottom">
      <div className="pb-clock"><strong>{clock.format(at)}</strong> МСК
        {ready&&error?<button className="pb-retry" title={error} onClick={retry}>Повторить загрузку</button>:
          loading?<small>Загружаю историю…</small>:second&&ready&&!last?<small>Нет сделок в интервале</small>:
          exhausted&&view.from<=floor?<small>Начало истории</small>:null}
      </div>
      <div className="pb-transport">
        <button aria-label="В начало видимого участка" disabled={!ready} data-tooltip="В начало видимого участка" onClick={()=>seek(Math.ceil(view.from))}>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><path d="M3 3h1.7v12H3z M15 3L6 9l9 6z"/></svg>
        </button>
        <button aria-label="Назад на свечу" data-tooltip="Назад на свечу (←)" disabled={!ready||index<=floor} onClick={()=>seek(index-1,true)}>‹</button>
        <button className="pb-play" aria-label={playing?'Пауза':'Воспроизвести'} disabled={!ready} onClick={toggle}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path d={playing?'M4 3h4v14H4z M12 3h4v14h-4z':'M5 3q0-1 1 0l11 6q2 1 0 2L6 17q-1 1-1 0z'}/>
          </svg>
        </button>
        <button aria-label="Вперёд на свечу" data-tooltip="Вперёд на свечу (→)" disabled={!ready||index>=latest} onClick={()=>seek(index+1,true)}>›</button>
        <select aria-label="Скорость воспроизведения" value={speed} onChange={e=>setSpeed(+e.target.value)}>
          {[.5,1,2,3,4,5,6,8,10,15,20,25,30,40,50].map(v=><option key={v} value={v}>{String(v).replace('.',',')}×</option>)}
        </select>
      </div>
      <div className="pb-pages">
        <button data-tooltip="На 120 свечей назад" aria-label="Раньше" onClick={()=>load(id,frame,at-120*range.step)}>‹</button>
        <span data-tooltip="Дата на белой линии · МСК">{dateLabel.format(at).replace(' г.','')}</span>
        <button data-tooltip="На 120 свечей вперёд" aria-label="Позже" disabled={index>=latest} onClick={()=>load(id,frame,Math.min(at+120*range.step,range.start+latest*range.step))}>›</button>
      </div>
    </div>
  </section>;
}

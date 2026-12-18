import {useEffect,useState} from 'react';
import {api,mutation} from '../../api.ts';
import {chartTimings} from '../chart/chart-timing.ts';

type VenueTraffic={frameBytes:number;perSecond:number;active:number;trades:number;quotes:number;liquidations:number;other:number};
type StreamReport={connections:number;bytes:number;seconds:number;peak:number;peakAt:number;binance:VenueTraffic;bybit:VenueTraffic};
type Report={localOnly:boolean;active:number;queued:number;cancelled:number;rejected:number;
  traffic:Record<string,{requests:number;bytes:number;errors:number;waitMs:number}>;
  marketStream?:StreamReport;listingReads?:{requests:number}};
const volume=(n:number)=>n<1024?n+' Б':n<1048576?Math.round(n/1024)+' КиБ':
  (n/1048576).toLocaleString('ru-RU',{maximumFractionDigits:2})+' МиБ';

function StreamUsage({data}:{data:StreamReport}){
  if(!data.binance||!data.bybit)return <p>Потоки сканера · {volume(data.bytes)} · открытий соединений {data.connections}</p>;
  return <>
    <h3>Потоки сканера</h3>
    <p>Входящие кадры WebSocket до распаковки, без TLS и TCP/IP.
      {' '}{data.seconds?'Средняя скорость за последние '+data.seconds+' с.':'Собираем данные за первую секунду.'}</p>
    {(['binance','bybit'] as const).map(exchange=>{
      const m=data[exchange];
      return <p key={exchange}>{exchange==='binance'?'Binance':'Bybit'} · {volume(Math.round(m.perSecond))}/с · всего {volume(m.frameBytes)} · активных соединений {m.active}</p>;
    })}
    {data.peak>0&&<p>Пик за секунду · {volume(data.peak)} · {new Date(data.peakAt).toLocaleString('ru-RU')}</p>}
    <p>После распаковки с запуска сервера · {volume(data.bytes)}. Котировки Bybit включают текущий OI.</p>
    {(['binance','bybit'] as const).map(exchange=>{
      const m=data[exchange];
      return <p key={exchange}>{exchange==='binance'?'Binance':'Bybit'} · сделки {volume(m.trades)} · котировки {volume(m.quotes)}
        {' '}· ликвидации {volume(m.liquidations)} · прочее {volume(m.other)}</p>;
    })}
  </>;
}

export function ChartNetworkSettings({csrf}:{csrf:string}){
  const [values,setValues]=useState<Report>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    const request=new AbortController();
    void api<Report>('chart-network',{signal:request.signal}).then(data=>{
      if(!request.signal.aborted&&typeof data?.localOnly==='boolean')setValues(data);
    }).catch(e=>{if(!request.signal.aborted&&e.status!==404)setError('Не удалось проверить режим графиков');});
    return ()=>request.abort();
  },[]);
  async function update(localOnly?:boolean){
    setBusy(true);setError('');
    try{
      setValues(await api<Report>('chart-network',localOnly===undefined?undefined:mutation(csrf,'PUT',{localOnly})));
    }catch{setError('Нет подтверждения от сервера. Обновите состояние.');}
    finally{setBusy(false);}
  }
  if(!values)return error?<p role="alert">{error} <button type="button" onClick={()=>void update()}>Обновить</button></p>:null;
  const traffic=Object.entries(values.traffic);
  const timing=chartTimings();
  return <section className="settings-block">
    <div className="section-title"><h2>Сеть</h2>
      <label><input type="checkbox" checked={values.localOnly} disabled={busy}
        onChange={event=>void update(event.target.checked)}/> Только локальные графики</label>
    </div>
    <p>{values.localOnly?'Загрузка графиков с бирж остановлена. Доступна сохранённая история.':'Графики используют до двух внешних запросов одновременно.'}
      {' '}Сканер продолжает наблюдение. Переключатель действует сразу во всех вкладках до перезапуска сервера.</p>
    {error&&<p role="alert">{error}</p>}
    <details><summary>Диагностика загрузки</summary>
      <p>Сетевой лимит графиков · активных {values.active} · ждут отправки {values.queued} · отменено {values.cancelled} · отклонено {values.rejected}</p>
      {timing.count>0&&<p>До отрисовки в этой вкладке · {timing.count} замеров · медиана {timing.median} мс · p95 {timing.p95} мс</p>}
      <p>С начала работы сервера. Объём ответов после распаковки, без сетевых заголовков.</p>
      {traffic.map(([key,m])=><p key={key}>{{charts:'Свечи',background:'Фоновые свечи',oi:'История OI',
        funding:'Фандинг',liveOi:'Текущий OI Binance',scanner:'Сканер REST'}[key]??key} · {m.requests} запр. · {volume(m.bytes)} · ошибок {m.errors}
        {m.requests>0&&' · ожидание отправки в среднем '+Math.round(m.waitMs/m.requests)+' мс'}</p>)}
      {values.listingReads&&<p>Календарь · {values.listingReads.requests} запр.</p>}
      {values.marketStream&&<StreamUsage data={values.marketStream}/>}
      <button type="button" disabled={busy} onClick={()=>void update()}>Обновить показатели</button>
    </details>
  </section>;
}

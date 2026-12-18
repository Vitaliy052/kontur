import {useEffect,useState} from 'react';
import {api,mutation} from '../../api.ts';
import {chartTimings} from '../chart/chart-timing.ts';

type Report={localOnly:boolean;active:number;queued:number;cancelled:number;rejected:number;
  traffic:Record<string,{requests:number;bytes:number;errors:number;waitMs:number}>;
  marketStream?:{connections:number;bytes:number};listingReads?:{requests:number}};
const volume=(n:number)=>n<1024?n+' Б':n<1048576?Math.round(n/1024)+' КиБ':
  (n/1048576).toLocaleString('ru-RU',{maximumFractionDigits:2})+' МиБ';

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
        funding:'Фандинг',scanner:'Сканер REST'}[key]??key} · {m.requests} запр. · {volume(m.bytes)} · ошибок {m.errors}
        {m.requests>0&&' · ожидание отправки в среднем '+Math.round(m.waitMs/m.requests)+' мс'}</p>)}
      {values.marketStream&&<p>Потоки сканера · {volume(values.marketStream.bytes)} · открытий соединений {values.marketStream.connections}</p>}
      {values.listingReads&&<p>Календарь · {values.listingReads.requests} запр.</p>}
      <button type="button" disabled={busy} onClick={()=>void update()}>Обновить показатели</button>
    </details>
  </section>;
}

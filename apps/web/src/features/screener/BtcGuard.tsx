import {withTimeout} from '../../request-signal.ts';
import {exchanges,exchangeNames} from '../../../../../packages/contracts/src/exchanges.ts';
import {useVisibleEffect} from '../../visible-effect.ts';
import {useState} from 'react';
import {api} from '../../api.ts';
import {defaultBtcGuard} from '../../../../../packages/contracts/src/btc-guard-defaults.ts';
import type {BtcGuardConfig,BtcGuardStatus} from '../../../../../packages/contracts/src/btc-guard.ts';

const labels={disabled:'Выключена',warming:'Накапливаю опору BTC',ready:'Готова',paused:'Пауза сигналов альткоинов',unavailable:'Нет свежих данных BTC'};
const percent=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
export function BtcGuardIndicator({revision}:{revision?:number}) {
  const [status,setStatus]=useState<BtcGuardStatus>(),[failed,setFailed]=useState(false);
  useVisibleEffect(()=>{
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
    async function refresh(){
      try{
        const next=await api<BtcGuardStatus>('btc-guard',{signal:withTimeout(controller.signal,5000)});
        if(!controller.signal.aborted&&next?.config&&exchanges.every(id=>next.exchanges?.[id])){setStatus(next);setFailed(false);}
      }catch{if(!controller.signal.aborted)setFailed(true);}
      finally{if(!controller.signal.aborted)timer=setTimeout(()=>void refresh(),3000);}
    }
    void refresh();return ()=>{controller.abort();clearTimeout(timer);};
  },[revision]);
  if(!status&&!failed)return null;
  const paused=!failed&&status&&Object.values(status.exchanges).some(row=>row.state==='paused');
  const unavailable=failed||status&&Object.values(status.exchanges).some(row=>row.state==='unavailable');
  const warming=status&&Object.values(status.exchanges).some(row=>row.state==='warming');
  return <details className="btc-guard-status" data-paused={!!paused}>
    <summary>{paused?'BTC · пауза':failed?'BTC · нет связи':!status?.config.enabled?'BTC · выкл':unavailable?'BTC · нет данных':warming?'BTC · прогрев':'Защита BTC'}</summary>
    <div role="status">
      {failed&&<p>Состояние защиты не обновлено. Последние сведения могут устареть.</p>}
      {status&&<><p>Порог ±{status.config.percent}% за {status.config.windowSec} с · пауза {status.config.pauseSec} с</p>
        {exchanges.map(exchange=>{
          const row=status.exchanges[exchange];
          return <p key={exchange}><strong>{exchangeNames[exchange]}</strong> · {labels[row.state]}
            {row.changePercent!==null?' · '+percent.format(row.changePercent)+'%':''}
            {row.pausedUntil?' · до '+new Date(row.pausedUntil).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow'}):''}
            {' · пропущено '+row.suppressed}</p>;
        })}
        <p>Параметры: Настройки → Сигналы.</p></>}
    </div>
  </details>;
}
export function BtcGuardSettings({value=defaultBtcGuard,onChange}:{value?:BtcGuardConfig;onChange:(value:BtcGuardConfig)=>void}) {
  return <section className="settings-block btc-guard-settings">
    <div className="section-title"><h2>Защита от массовых сигналов</h2><label><input type="checkbox" checked={value.enabled}
      onChange={event=>onChange({...value,enabled:event.target.checked})}/> Защита по движению BTC</label></div>
    <p>При резком движении BTC в любую сторону новые сигналы других монет временно не создаются. Действует отдельно для каждой биржи.</p>
    <div className="fields">
      <label>Движение BTC, %<input required type="number" min="0.01" max="100" step="0.01" value={value.percent} onChange={event=>onChange({...value,percent:event.target.value})}/></label>
      <label>Окно движения BTC, с<input required type="number" min="10" max="3600" step="1" value={value.windowSec} onChange={event=>onChange({...value,windowSec:Number(event.target.value)})}/></label>
      <label>Пауза сигналов альткоинов, с<input required type="number" min="1" max="86400" step="1" value={value.pauseSec} onChange={event=>onChange({...value,pauseSec:Number(event.target.value)})}/></label>
    </div>
    <p>Графики и ценовые уровни продолжают работать. Пропущенные сигналы после паузы не поступают задним числом. Новое резкое движение продлевает паузу.</p>
    <p>После запуска защите нужно накопить непрерывные данные BTC за выбранное окно. Если свежих данных BTC нет, новые паузы не включаются; уже начавшаяся длится до своего окончания.</p>
  </section>;
}

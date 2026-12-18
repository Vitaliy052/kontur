import type {WatchlistRow} from '../../../../../packages/contracts/src/market.ts';

export function NatrCoverage({rows,market,onMarket}:{rows:WatchlistRow[];market:boolean;onMarket:(enabled:boolean)=>void}){
  if(import.meta.env?.MODE==='browser')return null;
  const known=rows.filter(row=>row.natr5m!=null);
  const oldest=Math.min(...known.map(row=>row.natrAsOf??Infinity));
  const age=Math.max(0,Math.floor((Date.now()-oldest)/60_000));
  return <div className="natr-coverage">
    <span title="Сортировка и фильтр учитывают только рассчитанные инструменты. Показан возраст самого старого значения. При обходе рынка храним результат до 15 минут.">
      NATR · {known.length} из {rows.length}{Number.isFinite(oldest)&&(' · '+(age?'до '+(age+1)+' мин':'<1 мин'))}
    </span>
    <label title="Дополнительные фоновые запросы свечей для всех монет выбранных бирж. Прогресс зависит от сетевого лимита.">
      <input type="checkbox" aria-label="Рассчитывать NATR по всему рынку" checked={market}
        onChange={event=>onMarket(event.target.checked)}/> Весь рынок
    </label>
  </div>;
}

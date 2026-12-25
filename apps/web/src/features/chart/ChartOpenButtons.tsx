import {FavoriteButton} from '../watchlist/Favorites.tsx';
import {CoinGlassLink} from './CoinGlassLink.tsx';
import {VatagaButton} from './Vataga.tsx';

export function ChartOpenButtons({onOpen,onOpenExpanded,id,onMark,label='Развернуть график'}:{
  id:string;onMark:(id:string)=>void;onOpen:()=>void;onOpenExpanded:()=>void;label?:string;
}){
  return <span className="chart-open-actions">
    <FavoriteButton id={id} onMark={onMark}/>
    <button type="button" aria-label={label} data-tooltip="Один график" onClick={onOpen}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>
    </button>
    <button type="button" aria-label="Расширенный график" data-tooltip="Расширенный график · несколько таймфреймов"
      onClick={onOpenExpanded}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5"/></svg>
    </button>
    <VatagaButton id={id}/>
    <CoinGlassLink id={id} compact/>
  </span>;
}

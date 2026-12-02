export function ChartOpenButtons({onOpen,onOpenExpanded,label='Развернуть график'}:{
  onOpen:()=>void;onOpenExpanded:()=>void;label?:string;
}){
  return <span className="chart-open-actions">
    <button type="button" aria-label={label} title="Один график" onClick={onOpen}>↗</button>
    <button type="button" aria-label="Расширенный график" title="Расширенный график · четыре таймфрейма"
      onClick={onOpenExpanded}>⤢</button>
  </span>;
}

export function ChartPages({label,page,pageCount,onChange}:{label:string;page:number;pageCount:number;onChange:(page:number)=>void}) {
  const start=Math.max(1,Math.min(page-1,pageCount-2));
  const numbers=Array.from({length:Math.min(3,pageCount)},(_,i)=>start+i);
  return <nav className="chart-pages" aria-label={label}>
    <button type="button" aria-label="Предыдущая страница" disabled={page===1} onClick={()=>onChange(page-1)}>‹</button>
    {numbers.map(number=><button type="button" key={number} aria-current={page===number?'page':undefined} onClick={()=>onChange(number)}>{number}</button>)}
    <button type="button" aria-label="Следующая страница" disabled={page===pageCount} onClick={()=>onChange(page+1)}>›</button>
    <span aria-live="polite">Страница {page} из {pageCount}</span>
  </nav>;
}

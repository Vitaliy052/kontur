const paths={
  density:'M3 5h11 M3 10h18 M3 15h8 M3 20h14',
  trend:'M3 19L21 8 M3 13l5-7 4 5 5-8 4 2',
  brand:'M3 19V5h5v14H3 M13 5v14 M13 12l8-7 M13 12l8 7',
  pulse:'M2 12h5l3-9 5 18 3-9h4',grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  bookmark:'M5 21V4l1-1h12l1 1v17l-7-5-7 5z',list:'M3 6h12 M3 12h9 M3 18h15 M19 3v6m-3-3h6',
  book:'M4 3h16v18H4z M9 3v18 M12 8h5 M12 12h4',
  star:'M4 21V3h15l-4 5 4 5H4',
  search:'M18 10a7.5 7.5 0 1 0-15 0 7.5 7.5 0 1 0 15 0 M16 16l5 5',
  close:'M6 6l12 12 M18 6L6 18',left:'M14 6l-6 6 6 6',
  side:'M3 4h18v16H3z M9 4v16 M16 9l-3 3 3 3',plus:'M4 12h16 M12 4v16',
};
export function Icon({name,size=17}:{name:keyof typeof paths;size?:number}){
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

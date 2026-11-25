export function visibleOrder(pins:string[], ranked:string[],exchange:string,size:number,frozen:string[]|null) {
  const source=frozen??[...pins,...ranked];
  const filtered=source.filter(id=>exchange==='all'||id.startsWith(exchange+':'));
  return [...new Set(filtered)].slice(0,size);
}

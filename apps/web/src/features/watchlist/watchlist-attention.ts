export const attentionKey='kontur.watch.attention';
export const attentionFields=[
  {key:'priceChange24h',label:'Изменение 24 ч по модулю, %',min:0.01,max:100000,step:'any'},
  {key:'trades24h',label:'Сделки за 24 ч, шт.',min:1,max:1e12,step:'1'},
  {key:'volatility24h',label:'Волатильность 24 ч, %',min:0.01,max:100000,step:'any'},
  {key:'natr5m',label:'NATR 5 мин, %',min:0.01,max:100000,step:'any'},
] as const;
export type AttentionMetric=(typeof attentionFields)[number]['key'];
export type AttentionPreferences={enabled:boolean;thresholds:Record<AttentionMetric,number>};
export const attentionDefaults:AttentionPreferences={enabled:true,thresholds:{priceChange24h:5,trades24h:250000,volatility24h:10,natr5m:1.5}};

export function validAttentionThreshold(key:AttentionMetric,value:unknown):value is number {
  const field=attentionFields.find(field=>field.key===key)!;
  return typeof value==='number'&&Number.isFinite(value)&&value>=field.min&&value<=field.max&&
    (key!=='trades24h'||Number.isInteger(value));
}
export function normalizeAttention(value:unknown):AttentionPreferences {
  const saved=value&&typeof value==='object'?value as Partial<AttentionPreferences>:{};
  const thresholds={...attentionDefaults.thresholds};
  for(const {key} of attentionFields){
    const candidate=saved.thresholds?.[key];
    if(validAttentionThreshold(key,candidate)) thresholds[key]=candidate;
  }
  return {enabled:typeof saved.enabled==='boolean'?saved.enabled:true,thresholds};
}
export function readAttention():AttentionPreferences {
  try{return normalizeAttention(JSON.parse(localStorage.getItem(attentionKey)??'null'));}
  catch{return normalizeAttention(null);}
}
export function isAttentionDim(preferences:AttentionPreferences,key:AttentionMetric,value:number|null|undefined) {
  if(!preferences.enabled) return false;
  if(value==null||!Number.isFinite(value)) return true;
  return (key==='priceChange24h'?Math.abs(value):value)<preferences.thresholds[key];
}

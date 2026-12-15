import type {InstrumentQuote} from '../../../packages/contracts/src/market.ts';

let unauthorized:(()=>void)|undefined;

export function onUnauthorized(logout:()=>void) {
  unauthorized=logout;
  return ()=>{unauthorized=undefined;};
}

export const isUnauthorized=(error:unknown)=>error instanceof Error&&'status' in error&&error.status===401;

export async function api<T>(path:string,init?:RequestInit):Promise<T> {
  if(import.meta.env?.MODE==='browser'){
    const {browserRequest}=await import('./browser-market.ts');
    return await browserRequest(path,init) as T;
  }
  const sessionHandler=unauthorized;
  const response=await fetch('/api/'+path,init);
  if(response.status===401&&path!=='login'&&!init?.signal?.aborted&&sessionHandler===unauthorized) sessionHandler?.();
  if(!response.ok) throw Object.assign(Error((await response.json().catch(()=>({})))?.error??'Ошибка запроса'),{status:response.status});
  if(response.status===204) return undefined as T;
  return response.json() as Promise<T>;
}
export function instrumentQuote(id:string,signal:AbortSignal){
  return api<InstrumentQuote>('watchlist/instrument?'+new URLSearchParams({instrumentId:id}),{signal});
}

export const mutation=(csrf:string,method:string,value?:unknown):RequestInit=>({
  method,headers:{'x-csrf-token':csrf,...(value===undefined?{}:{'content-type':'application/json'})},
  body:value===undefined?undefined:JSON.stringify(value),
});

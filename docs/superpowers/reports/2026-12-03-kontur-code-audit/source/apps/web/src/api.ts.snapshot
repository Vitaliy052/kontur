export async function api<T>(path:string,init?:RequestInit):Promise<T> {
  const response=await fetch('/api/'+path,init);
  if(!response.ok) throw Object.assign(Error((await response.json().catch(()=>({}))).error??'Ошибка запроса'),{status:response.status});
  if(response.status===204) return undefined as T;
  return response.json() as Promise<T>;
}
export const mutation=(csrf:string,method:string,value?:unknown):RequestInit=>({
  method,headers:{'x-csrf-token':csrf,...(value===undefined?{}:{'content-type':'application/json'})},
  body:value===undefined?undefined:JSON.stringify(value),
});

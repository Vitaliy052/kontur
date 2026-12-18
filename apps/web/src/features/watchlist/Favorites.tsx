import {useSyncExternalStore} from 'react';
import {storage} from '../../storage.ts';

const key='kontur.watch.favorites';
function read(){
  try{
    const saved:unknown=JSON.parse(storage.getItem(key)??'[]');
    return Array.isArray(saved)?saved.filter((id):id is string=>typeof id==='string'):[];
  }catch{return [];}
}
let favorites=read();
const listeners=new Set<()=>void>();
function publish(next:string[]){
  favorites=next;
  listeners.forEach(fn=>fn());
}
function sync(event:StorageEvent){
  if(event.key===key||event.key===null)publish(read());
}
function subscribe(fn:()=>void){
  if(!listeners.size)window.addEventListener('storage',sync);
  listeners.add(fn);
  return ()=>{
    listeners.delete(fn);
    if(!listeners.size)window.removeEventListener('storage',sync);
  };
}
export function useFavorites(){
  return useSyncExternalStore(subscribe,()=>favorites);
}
function save(next:string[]){
  storage.setItem(key,JSON.stringify(next));
  publish(next);
}
export function removeInactive(inactive:Set<string>){
  // Read again because another tab can add favorites during the catalogue check.
  save(read().filter(id=>!inactive.has(id)));
}
export function Flag() {
  return <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true">
    <path className="watch-flag-banner" d="M4 2.5h8.5l-2 3 2 3H4" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round"/>
    <path d="M4 2.5V14" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round"/>
  </svg>;
}
export function FavoriteButton({id,onMark,current=false}:{id:string;onMark?:(id:string)=>void;current?:boolean}){
  const marked=useFavorites().includes(id);
  const title=current?(marked?'Снять флажок с текущего инструмента ':'Отметить флажком текущий инструмент '):
    marked?'Снять флажок ':'Отметить флажком ';
  return <button type="button" className="watch-flag" aria-label={title+id.split(':')[2]} aria-pressed={marked}
    data-tooltip={marked?'Убрать из избранного':'В список наблюдения · Избранное'}
    onClick={event=>{
      event.stopPropagation();
      save(marked?favorites.filter(other=>other!==id):[...favorites,id]);
      if(!marked)onMark?.(id);
    }}><Flag/></button>;
}

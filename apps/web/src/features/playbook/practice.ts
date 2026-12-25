import {useCallback,useEffect,useState} from 'react';
import {z} from 'zod';
import {drawingSchema,type Drawing} from '../../../../../packages/contracts/src/drawings.ts';
import type {DrawingStore} from '../chart/DrawingTools.tsx';

const schema=z.array(z.object({id:z.string(),version:z.number().int(),value:drawingSchema}));

export function usePracticeDrawings(id:string):DrawingStore{
  const key='kontur.playbook.drawings.v1.'+id;
  const [snapshot,setSnapshot]=useState<{key:string;rows:Drawing[]}>();
  const load=useCallback(async()=>{
    try{
      const rows=schema.parse(JSON.parse(localStorage.getItem(key)??'[]'));
      setSnapshot({key,rows});
      return rows;
    }catch{
      throw Error('Не удалось открыть разметку плэйбука в этом браузере.');
    }
  },[key]);
  useEffect(()=>{
    function sync(event:StorageEvent){
      if(event.key===key||event.key===null)void load().catch(()=>{});
    }
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[key,load]);
  async function change(update:(rows:Drawing[])=>Drawing[],target?:Drawing){
    const rows=await load();
    if(target&&!rows.some(d=>d.id===target.id&&d.version===target.version)){
      throw Error('Рисунок изменён в другой вкладке. Попробуйте ещё раз.');
    }
    const next=update(rows);
    try{localStorage.setItem(key,JSON.stringify(next))}
    catch{throw Error('Не удалось сохранить разметку. Проверьте доступ к хранилищу браузера.')}
    setSnapshot({key,rows:next});
  }
  return {
    drawings:snapshot?.key===key?{[id]:snapshot.rows}:{},load,
    add:(_,value)=>change(rows=>[...rows,{id:crypto.randomUUID(),version:1,value}]),
    remove:(_,drawing)=>change(rows=>rows.filter(d=>d.id!==drawing.id),drawing),
    edit:(_,drawing,value)=>change(rows=>rows.map(d=>d.id===drawing.id?{...d,value,version:d.version+1}:d),drawing)
  };
}

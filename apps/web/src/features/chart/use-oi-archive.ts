import {useVisibleEffect} from '../../visible-effect.ts';
import {useRef,useState} from 'react';
import type {ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import type {OiPoint} from '../../../../../packages/contracts/src/wire.ts';
import {api} from '../../api.ts';
import {mergeChartOi} from './chart-data.ts';

const empty:OiPoint[]=[];
export function useOiArchive(id:string,frame:ChartFrame,from?:number,at?:number) {
  const scope=id+'|'+frame+'|'+(at??'live');
  const [snapshot,setSnapshot]=useState<{scope:string;points:OiPoint[]}>();
  const loaded=useRef<{scope:string;from:number}|undefined>(undefined);
  useVisibleEffect(()=>{
    if(from===undefined) return;
    const start=from;
    const request=new AbortController();
    const coveredFrom=loaded.current?.scope===scope?loaded.current.from:undefined;
    let upper=coveredFrom!==undefined&&start<coveredFrom?coveredFrom:at===undefined?undefined:at+1;
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function load() {
      let success=false;
      try{
        const query=new URLSearchParams({instrumentId:id,frame,from:String(start)});
        if(upper!==undefined) query.set('before',String(upper));
        const points=await api<OiPoint[]>('chart-oi?'+query,{signal:request.signal});
        if(request.signal.aborted) return;
        success=true;
        loaded.current={scope,from:Math.min(start,coveredFrom??start)};
        upper=at===undefined?undefined:at+1;
        setSnapshot(previous=>({scope,points:previous?.scope===scope?mergeChartOi(previous.points,points):points}));
      }catch{
        // Streams and stored samples remain visible while the exchange archive is unavailable.
      }finally{
        if(!request.signal.aborted&&(at===undefined||!success)) timer=setTimeout(()=>void load(),success?60_000:15_000);
      }
    }
    void load();
    return ()=>{request.abort();clearTimeout(timer);};
  },[id,frame,scope,from,at]);
  return from!==undefined&&snapshot?.scope===scope?snapshot.points:empty;
}

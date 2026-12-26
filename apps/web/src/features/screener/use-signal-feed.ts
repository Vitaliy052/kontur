import {useEffect,useReducer} from 'react';
import {signalRetentionMs,type Signal} from '../../../../../packages/contracts/src/wire.ts';

type Feed={screenerSignals:Signal[];recent:Signal[]};
type Update={type:'snapshot';signals:Signal[];signalAlternatives?:Signal[]}
  |{type:'signal';signal:Signal}|{type:'expire';now:number};

export function updateFeed(state:Feed,action:Update):Feed{
  if(action.type==='snapshot')return {
    recent:action.signals.slice(0,200),
    screenerSignals:[...action.signals,...action.signalAlternatives??[]].sort((a,b)=>b.seq-a.seq),
  };
  if(action.type==='signal'){
    const s=action.signal;
    return {
      recent:[s,...state.recent.filter(x=>x.id!==s.id)].slice(0,200),
      screenerSignals:[s,...state.screenerSignals.filter(x=>x.instrumentId!==s.instrumentId||x.ruleId!==s.ruleId)],
    };
  }
  const cutoff=action.now-signalRetentionMs;
  const keep=(list:Signal[])=>list.some(s=>s.marketAt<cutoff)?list.filter(s=>s.marketAt>=cutoff):list;
  const recent=keep(state.recent),screenerSignals=keep(state.screenerSignals);
  return recent===state.recent&&screenerSignals===state.screenerSignals?state:{recent,screenerSignals};
}

export function useSignalFeed(){
  const [state,dispatch]=useReducer(updateFeed,{recent:[],screenerSignals:[]});
  useEffect(()=>{
    const expire=()=>{if(!document.hidden)dispatch({type:'expire',now:Date.now()});};
    const timer=setInterval(expire,60000);
    document.addEventListener('visibilitychange',expire);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',expire);};
  },[]);
  return [state,dispatch] as const;
}

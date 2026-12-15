import {useEffect} from 'react';
import type {DependencyList,EffectCallback} from 'react';

// Stop the entire polling cycle (including its outstanding request) on hide.
// Start once immediately on return, regardless of how many ticks were missed.
export function whileVisible(start:EffectCallback) {
  let cleanup:ReturnType<EffectCallback>;
  function sync(){
    cleanup?.();
    cleanup=document.hidden?undefined:start();
  }
  document.addEventListener('visibilitychange',sync);
  sync();
  return ()=>{
    document.removeEventListener('visibilitychange',sync);
    cleanup?.();
  };
}

export function useVisibleEffect(start:EffectCallback,deps:DependencyList) {
  useEffect(()=>whileVisible(start),deps);
}

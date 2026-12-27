import {useEffect,useLayoutEffect,useRef,useState,type Dispatch,type SetStateAction} from 'react';
import type {Workspace} from '../../../../../packages/contracts/src/settings.ts';
import type {Bootstrap} from '../../../../../packages/contracts/src/wire.ts';
import {api,mutation} from '../../api.ts';
import {withTimeout} from '../../request-signal.ts';
import {storage} from '../../storage.ts';

type Layout=Bootstrap['workspace'];
type Change=Partial<Workspace>|((value:Workspace)=>Partial<Workspace>|undefined);
const layoutKey='kontur.workspaceVersion',settingsKey='kontur.settingsVersion';
const browserOnly=import.meta.env?.MODE==='browser';

export function useWorkspace(csrf:string,data:Bootstrap|undefined,setData:Dispatch<SetStateAction<Bootstrap|undefined>>){
  const current=useRef(data?.workspace);
  const queue=useRef(Promise.resolve());
  const lifetime=useRef<AbortController>(undefined);
  const [workspaceError,setError]=useState('');
  useLayoutEffect(()=>{
    const next=data?.workspace;
    if(next&&next.version>(current.current?.version??0))current.current=next;
  },[data?.workspace]);

  function apply(workspace:Layout){
    if(workspace.version<=(current.current?.version??0))return;
    current.current=workspace;
    setData(prev=>prev&&workspace.version>prev.workspace.version?{...prev,workspace}:prev);
  }
  function applySettings(settings:Bootstrap['settings']){
    setData(prev=>prev&&settings.version>prev.settings.version?{...prev,settings}:prev);
  }
  function settingsSaved(settings:Bootstrap['settings']){
    applySettings(settings);
    if(!browserOnly)storage.setItem(settingsKey,String(settings.version));
  }
  useEffect(()=>{
    const controller=lifetime.current=new AbortController();
    const retries=new Map<string,ReturnType<typeof setTimeout>>();
    const revisions=new Map<string,number>();
    async function refresh(key:string,revision:number,attempt=0){
      if(controller.signal.aborted||revision!==revisions.get(key))return;
      const signal=withTimeout(controller.signal,8000);
      try{
        const result=key===layoutKey?await api<Layout>('workspace',{signal}).then(value=>{apply(value);return value;}):
          await api<Bootstrap['settings']>('settings',{signal}).then(value=>{applySettings(value);return value;});
        if(browserOnly||result.version>=revision)return;
      }catch{/* Retry a failed read without replaying any edits. */}
      if(!controller.signal.aborted&&revision===revisions.get(key)&&attempt<4){
        retries.set(key,setTimeout(()=>void refresh(key,revision,attempt+1),1000*2**attempt));
      }
    }
    function changed(event:StorageEvent){
      if(!event.newValue)return;
      const key=browserOnly?event.key==='kontur.browser.workspace'?layoutKey:
        event.key==='kontur.browser.settings'?settingsKey:null:event.key;
      if(key!==layoutKey&&key!==settingsKey)return;
      const revision=browserOnly?(revisions.get(key)??0)+1:Number(event.newValue);
      if(!browserOnly&&(!Number.isSafeInteger(revision)||key===layoutKey&&revision<=(current.current?.version??0)))return;
      clearTimeout(retries.get(key));
      revisions.set(key,revision);
      void refresh(key,revision);
    }
    window.addEventListener('storage',changed);
    return ()=>{
      controller.abort();
      for(const timer of retries.values())clearTimeout(timer);
      window.removeEventListener('storage',changed);
    };
  },[]);

  function saveWorkspace(change:Change){
    const signal=lifetime.current?.signal;
    if(!signal)return;
    // Derive the next edit from the last acknowledged version, even between React renders.
    queue.current=queue.current.then(async()=>{
      const base=current.current;
      if(!base||signal.aborted)return;
      const update=typeof change==='function'?change(base.value):change;
      if(!update)return;
      try{
        const workspace=await api<Layout>('workspace',{...mutation(csrf,'PUT',{
          expectedVersion:base.version,value:{...base.value,...update},
        }),signal:withTimeout(signal,10_000)});
        if(signal.aborted)return;
        apply(workspace);
        setError('');
        if(!browserOnly)storage.setItem(layoutKey,String(workspace.version));
      }catch(e){
        if(signal.aborted)return;
        setError((e as Error).message);
        if(e instanceof Error&&'status' in e&&e.status===409){
          await api<Layout>('workspace',{signal:withTimeout(signal,8000)}).then(apply).catch(()=>{});
        }
      }
    });
    return queue.current;
  }
  const pins=data?.workspace.value.pins??[];
  function pin(id:string){
    const remove=pins.includes(id);
    void saveWorkspace(({pins})=>remove===pins.includes(id)
      ?{pins:remove?pins.filter(x=>x!==id):[...pins,id]}:undefined);
  }
  function movePin(id:string){
    void saveWorkspace(({pins})=>{
      const i=pins.indexOf(id);
      if(i<1)return;
      const next=[...pins];
      [next[i-1],next[i]]=[next[i],next[i-1]];
      return {pins:next};
    });
  }
  return {pins,pin,movePin,saveWorkspace,settingsSaved,workspaceError};
}

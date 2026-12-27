import {useEffect,useLayoutEffect,useRef,useState,type Dispatch,type SetStateAction} from 'react';
import {exchanges} from '../../../../../packages/contracts/src/exchanges.ts';
import type {Bootstrap,Signal} from '../../../../../packages/contracts/src/wire.ts';
import type {PriceAlertEvent} from '../../../../../packages/contracts/src/price-alerts.ts';
import {api,isUnauthorized} from '../../api.ts';
import {parseServerMessage} from '../../server-message.ts';
import {whileVisible} from '../../visible-effect.ts';
import {withTimeout} from '../../request-signal.ts';
import {usePriceAlerts} from '../price-alerts/PriceAlerts.tsx';
import type {ChartCache} from '../chart/chart-cache.ts';
import {createChartSubscription} from '../chart/chart-subscription.ts';
import type {useSignalFeed} from './use-signal-feed.ts';

const browserOnly=import.meta.env?.MODE==='browser';
const retryMs=(attempt:number)=>Math.min(30_000,1500*2**attempt);
function mergeSnapshot(old:Bootstrap|undefined,snapshot:Bootstrap,full:boolean){
  if(!old)return snapshot;
  const sources={...old.sources};
  for(const exchange of exchanges){
    const status=snapshot.sources[exchange];
    if(status&&status.at>(sources[exchange]?.at??-1))sources[exchange]=status;
  }
  return {...(full?snapshot:old),sources,
    workspace:snapshot.workspace.version>old.workspace.version?snapshot.workspace:old.workspace,
    settings:snapshot.settings.version>old.settings.version?snapshot.settings:old.settings};
}

type Options={
  charts:ChartCache;subscribed:string[];
  setData:Dispatch<SetStateAction<Bootstrap|undefined>>;setError:(message:string)=>void;
  receiveAlert:(signal:Signal)=>void;updateSignals:ReturnType<typeof useSignalFeed>[1];
};

export function useDashboardStream({charts,subscribed,setData,setError,receiveAlert,updateSignals}:Options){
  const {receive:priceReceive,refresh:priceRefresh}=usePriceAlerts();
  const [connection,setConnection]=useState('Подключение');
  const [pumpRevisions,setPumpRevisions]=useState<Record<string,number>>({});
  const [subscription]=useState(()=>createChartSubscription(charts));
  const socket=useRef<WebSocket|null>(null);
  const activeIds=useRef<string[]>([]);
  const idsKey=subscribed.join(',');
  useLayoutEffect(()=>{
    activeIds.current=idsKey?idsKey.split(','):[];
    const ws=socket.current;
    if(ws&&ws.readyState===WebSocket.OPEN)subscription.subscribe(ws,activeIds.current);
  },[idsKey,subscription]);

  useEffect(()=>{
    let stopped=false;
    let retry:ReturnType<typeof setTimeout>|undefined;
    let cursor=0;
    const bootstrapRequest=new AbortController();
    let bootstrapDelay=1000;
    let disconnects=0;
    let stopRecovery:(()=>void)|undefined;
    const load=async()=>{
      try {
        const snapshot=await api<Bootstrap>('bootstrap',{signal:withTimeout(bootstrapRequest.signal,15_000)});
        if(stopped) return;
        bootstrapDelay=1000;
        setError('');
        cursor=snapshot.cursor;
        setData(old=>mergeSnapshot(old,snapshot,true));
        setPumpRevisions({});
        updateSignals({type:'snapshot',signals:snapshot.signals,signalAlternatives:snapshot.signalAlternatives});
        if(browserOnly){
          const {startScanner}=await import('../../browser-market.ts');
          if(!stopped)stopRecovery=startScanner(setConnection,s=>{
            receiveAlert(s);
            updateSignals({type:'signal',signal:s});
          });
        }else connect(false);
      } catch(e) {
        if(stopped) return;
        if(isUnauthorized(e)) return;
        setError((e as Error).message);
        retry=setTimeout(()=>void load(),bootstrapDelay);
        bootstrapDelay=Math.min(30_000,bootstrapDelay*2);
      }
    };
    const connect=(refreshSources=true)=>{
      if(stopped) return;
      const ws=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/ws');
      let resync=false;
      let feedReady=false;
      let priceReady=false;
      let priceChanged=false;
      let pricePending:PriceAlertEvent[]=[];
      let readyAt:number|undefined;
      const recoverPrices=()=>{
        if(priceReady)return;
        const controller=new AbortController();
        const {signal}=controller;
        let failures=0;
        let timer:ReturnType<typeof setTimeout>;
        async function recover(){
          const applied=await priceRefresh(true,signal).catch(()=>false);
          if(signal.aborted||stopped||socket.current!==ws||ws.readyState!==WebSocket.OPEN)return;
          if(!applied){timer=setTimeout(()=>void recover(),retryMs(failures++));return;}
          priceReady=true;
          const pending=pricePending.sort((a,b)=>a.seq-b.seq);
          pricePending=[];
          for(const event of pending)priceReceive(event,false);
          if(pending.length||priceChanged)void priceRefresh().catch(()=>{});
          priceChanged=false;
        }
        void recover();
        return ()=>{controller.abort();clearTimeout(timer);};
      };
      socket.current=ws;
      ws.onopen=()=>{
        if(stopped||socket.current!==ws)return;
        stopRecovery=whileVisible(recoverPrices);
        setConnection('Синхронизация');
        ws.send(JSON.stringify({type:'feed.subscribe',afterSeq:cursor}));
        subscription.subscribe(ws,activeIds.current);
        if(refreshSources) void api<Bootstrap>('bootstrap',{signal:AbortSignal.timeout(5000)}).then(snapshot=>{
          if(stopped||socket.current!==ws||ws.readyState!==WebSocket.OPEN) return;
          setData(old=>old&&mergeSnapshot(old,snapshot,false));
        }).catch(()=>{});
      };
      ws.onmessage=event=>{
        if(stopped||resync||socket.current!==ws||ws.readyState!==WebSocket.OPEN)return;
        const message=parseServerMessage(event.data);
        if(!message)return;
        if('generation' in message)return subscription.receive(ws,message);
        switch(message.type) {
          case 'price-alert.created':
            if(priceReady)priceReceive(message.event);
            else if(pricePending.length<500)pricePending.push(message.event);
            else {resync=true;ws.close();}
            break;
          case 'price-alert.changed':
            if(priceReady&&!document.hidden)void priceRefresh().catch(()=>{});
            else priceChanged=true;
            break;
          case 'feed.ready':
            setConnection('В эфире');
            readyAt??=Date.now();
            feedReady=true;
            break;
          case 'signal.created': {
            const s=message.signal;
            if(s.seq<=cursor) break;
            cursor=s.seq;
            if(feedReady) receiveAlert(s);
            updateSignals({type:'signal',signal:s});
            break;
          }
          case 'source.status':
            setData(old=>old&&({...old,sources:{...old.sources,[message.exchange]:message.status}}));
            break;
          case 'pump.updated':
            setPumpRevisions(old=>{
              const next={...old};
              delete next[message.id];
              next[message.id]=(old[message.id]??0)+1;
              const keys=Object.keys(next);
              if(keys.length>1000)delete next[keys[0]];
              return next;
            });
            break;
          case 'resync.required':
            resync=true;
            ws.close();
            break;
        }
      };
      ws.onclose=event=>{
        if(stopped||socket.current!==ws) return;
        stopRecovery?.();
        subscription.reset();
        setConnection('Связь прервана');
        socket.current=null;
        if(readyAt!==undefined&&Date.now()-readyAt>=10_000)disconnects=0;
        const reconnect=()=>{
          if(!stopped)retry=setTimeout(()=>resync?void load():connect(),retryMs(disconnects++));
        };
        if(event.code===1008) {
          void api('session',{signal:AbortSignal.timeout(10_000)}).then(reconnect,error=>{
            if(!isUnauthorized(error))reconnect();
          });
        } else reconnect();
      };
    };
    void load();
    return ()=>{stopped=true;stopRecovery?.();bootstrapRequest.abort();clearTimeout(retry);subscription.reset();socket.current?.close();socket.current=null;};
  },[subscription,receiveAlert,priceReceive,priceRefresh,setData,setError,updateSignals]);
  return {connection,pumpRevisions};
}

import type {Exchange,Trade,SourceState} from '../../../../packages/contracts/src/market.ts';
import {defaultBtcGuard} from '../../../../packages/contracts/src/btc-guard.ts';
import type {BtcGuardConfig,BtcGuardStatus} from '../../../../packages/contracts/src/btc-guard.ts';
import {Decimal} from './decimal.ts';

const freshnessMs=5000;
type Venue={points:{at:number;price:string}[];lastAt:number|null;updatedAt:number|null;pausedUntil:number|null;changePercent:number|null;suppressed:number;since:number};
const venue=():Venue=>({points:[],lastAt:null,updatedAt:null,pausedUntil:null,changePercent:null,suppressed:0,since:0});
export class BtcGuard {
  private config:BtcGuardConfig;
  private venues:Record<Exchange,Venue>={binance:venue(),bybit:venue()};
  constructor(config:BtcGuardConfig=defaultBtcGuard) {this.config={...config};}
  configure(config:BtcGuardConfig=defaultBtcGuard) {
    if(JSON.stringify(config)===JSON.stringify(this.config)) return;
    for(const exchange of ['binance','bybit'] as const) {
      this.reset(exchange);
      if(!config.enabled||!this.config.enabled) this.venues[exchange].pausedUntil=null;
    }
    this.config={...config};
  }
  reset(exchange:Exchange,at=0) {
    const v=this.venues[exchange];v.points=[];v.lastAt=null;v.updatedAt=null;v.changePercent=null;v.since=Math.max(v.since,at);
  }
  observe(trade:Trade&{receivedMono?:number}) {
    if(!this.config.enabled) return;
    const [exchange,,symbol]=trade.instrumentId.split(':');
    if(symbol!=='BTCUSDT'||(exchange!=='binance'&&exchange!=='bybit')) return;
    const v=this.venues[exchange];
    // Replayed, future-dated, duplicate and reordered ticks cannot establish coverage or extend a pause.
    if((trade.receivedMono!==undefined&&performance.now()-trade.receivedMono>freshnessMs)||
      trade.eventAt<v.since||trade.receivedAt-trade.eventAt>freshnessMs||trade.eventAt-trade.receivedAt>1000||
      (v.lastAt!==null&&trade.eventAt<=v.lastAt)||Number(trade.price)<=0) return;
    if(v.lastAt!==null&&trade.eventAt-v.lastAt>freshnessMs) this.reset(exchange,trade.eventAt);
    v.lastAt=trade.eventAt;v.updatedAt=trade.receivedAt;
    const target=trade.eventAt-this.config.windowSec*1000;
    while(v.points.length>1&&v.points[1].at<=target) v.points.shift();
    const reference=v.points[0];
    v.changePercent=null;
    if(reference&&reference.at<=target&&target-reference.at<=freshnessMs) {
      const change=new Decimal(trade.price).div(reference.price).minus(1).times(100);
      v.changePercent=change.toNumber();
      if(change.abs().gte(this.config.percent)) v.pausedUntil=Math.max(v.pausedUntil??0,trade.receivedAt+this.config.pauseSec*1000);
    }
    // One observed price per second bounds storage independently of BTC tick rate.
    if(!v.points.length||Math.floor(v.points.at(-1)!.at/1000)!==Math.floor(trade.eventAt/1000))
      v.points.push({at:trade.eventAt,price:trade.price});
  }
  blocked(id:string,now:number) {
    const [exchange,,symbol]=id.split(':');
    return this.config.enabled&&symbol!=='BTCUSDT'&&(exchange==='binance'||exchange==='bybit')&&
      now<(this.venues[exchange].pausedUntil??0);
  }
  suppress(id:string) {const exchange=id.split(':')[0] as Exchange;this.venues[exchange].suppressed++;}
  status(now:number,sources:Partial<Record<Exchange,SourceState>>={}):BtcGuardStatus {
    const row=(exchange:Exchange):BtcGuardStatus['exchanges'][Exchange]=>{
      const v=this.venues[exchange],source=sources[exchange];
      const available=(!source||source.state==='live'||source.state==='warming')&&!source?.unavailableIds?.includes(exchange+':usdt-perp:BTCUSDT');
      const fresh=v.updatedAt!==null&&now-v.updatedAt<=freshnessMs;
      const pausedUntil=(v.pausedUntil??0)>now?v.pausedUntil:null;
      return {state:!this.config.enabled?'disabled':pausedUntil?'paused':!available||!fresh?'unavailable':
        v.changePercent===null?'warming':'ready',changePercent:fresh?v.changePercent:null,pausedUntil,
        suppressed:v.suppressed,updatedAt:v.updatedAt};
    };
    return {config:{...this.config},exchanges:{binance:row('binance'),bybit:row('bybit')}};
  }
}

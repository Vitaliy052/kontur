import type {Exchange} from '../../../../packages/contracts/src/market.ts';

export type StreamKind='trades'|'quotes'|'liquidations'|'other';
const counters=()=>({connections:0,active:0,frameBytes:0,messages:0,bytes:0,trades:0,quotes:0,liquidations:0,other:0});
type Second={at:number;binance:number;bybit:number};

// One bucket per wall-clock second across all shards, including overlapping handovers.
// Keep the current partial second separate from the last 60 completed seconds.
export class StreamTraffic {
  readonly binance=counters();
  readonly bybit=counters();
  private buckets:Second[]=[];
  private start:number;
  private peak=0;
  private peakAt=0;

  constructor(now=Date.now()){this.start=Math.floor(now/1000);}

  receive(exchange:Exchange,bytes:number,now=Date.now()){
    this[exchange].frameBytes+=bytes;
    const at=Math.floor(now/1000),index=at%61;
    let second=this.buckets[index];
    if(second?.at!==at)second=this.buckets[index]={at,binance:0,bybit:0};
    second[exchange]+=bytes;
    const total=second.binance+second.bybit;
    if(total>this.peak){
      this.peak=total;
      this.peakAt=at*1000;
    }
  }

  snapshot(now=Date.now()){
    const end=Math.floor(now/1000),seconds=Math.max(0,Math.min(60,end-this.start));
    const venue=(exchange:Exchange)=>{
      let sum=0;
      for(const second of this.buckets){
        if(second&&second.at>=end-seconds&&second.at<end)sum+=second[exchange];
      }
      return {...this[exchange],perSecond:seconds?sum/seconds:0};
    };
    const binance=venue('binance'),bybit=venue('bybit');
    return {binance,bybit,seconds,peak:this.peak,peakAt:this.peakAt,
      connections:binance.connections+bybit.connections,messages:binance.messages+bybit.messages,
      bytes:binance.bytes+bybit.bytes};
  }
}

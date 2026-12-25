import type {Bar,Trade} from '../../../../../packages/contracts/src/market.ts';
import {Decimal} from '../decimal.ts';
import {frameBucket} from '../../../../../packages/contracts/src/time.ts';

// The engine has already discarded duplicate trades. Keep only the open minute here.
export class Minutes {
  current?:Bar;
  private first=0;
  private seen=new Set<string>();
  observe(t:Trade):Bar|'gap'|undefined{
    const openAt=frameBucket(t.eventAt,'1m'),old=this.current;
    if(old&&openAt<old.openAt)return 'gap';
    if(!old||openAt>old.openAt){
      this.first=t.eventAt;
      this.seen.clear();
      this.seen.add(t.tradeId);
      this.current={openAt,open:t.price,close:t.price,high:t.price,low:t.price,lastTradeAt:t.eventAt,
        turnover:t.quoteTurnover,revision:0,quality:'complete',final:false};
      if(old)return openAt-old.openAt===60000?{...old,final:true}:'gap';
    }else{
      if(this.seen.has(t.tradeId))return;
      if(this.seen.size>=50000)this.seen.clear();
      this.seen.add(t.tradeId);
      if(t.eventAt<this.first){this.first=t.eventAt;old.open=t.price;}
      if(t.eventAt>=old.lastTradeAt!){old.close=t.price;old.lastTradeAt=t.eventAt;}
      if(+t.price>+old.high)old.high=t.price;
      if(+t.price<+old.low)old.low=t.price;
      old.turnover=new Decimal(old.turnover).plus(t.quoteTurnover).toFixed();
      old.revision++;
    }
  }
}

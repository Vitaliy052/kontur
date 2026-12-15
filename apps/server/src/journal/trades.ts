import type {JournalAccount,JournalTrade} from '../../../../packages/contracts/src/journal.ts';
import {Decimal} from '../market/decimal.ts';

type EventBase={id:string;symbol:string;at:number};
type Fill=EventBase&{
  side:'buy'|'sell';qty:string;price:string;fee:string;
  position?:'long'|'short';closedSize?:string;realized?:string;
};
export type JournalEvent=Fill|(EventBase&{funding:string;position?:'long'|'short'});

type Position={
  trade:JournalTrade;remaining:Decimal;total:Decimal;opened:Decimal;closed:Decimal;cost:Decimal;
  fees:Decimal;funding:Decimal;gross:Decimal;
};
const zero=new Decimal(0);
const order=new Intl.Collator('en',{numeric:true});
export function groupTrades(account:JournalAccount,events:JournalEvent[]) {
  const active=new Map<string,Position>(),trades:JournalTrade[]=[];
  let incomplete=false;
  function apply(fill:Fill,direction:'long'|'short',closing:boolean,qty:Decimal,fee:Decimal) {
    const {at,symbol,side,price,id}=fill,key=symbol+':'+direction;
    let p=active.get(key);
    if(closing&&(!p||qty.gt(p.remaining))) {
      // The first execution may close a position opened before the history window.
      incomplete=true;
      if(p) active.delete(key);
      return;
    }
    if(!p) {
      p={remaining:zero,total:zero,opened:zero,closed:zero,cost:zero,fees:zero,funding:zero,gross:zero,
        trade:{id:account.id+':'+id,accountId:account.id,exchange:account.exchange,symbol,side:direction,
          openedAt:at,closedAt:null,entry:0,exit:null,qty:0,gross:0,fees:0,funding:0,pnl:0,fills:[]}};
      active.set(key,p);
    }
    p.trade.fills.push({id,at,side,price:+price,qty:qty.toNumber(),fee:fee.toNumber()});
    p.fees=p.fees.plus(fee);
    if(closing) {
      const realized=fill.realized??qty.mul(new Decimal(price).minus(p.cost)).mul(direction==='long'?1:-1);
      p.gross=p.gross.plus(realized);
      p.remaining=p.remaining.minus(qty);
      p.closed=p.closed.plus(qty.mul(price));
      if(p.remaining.isZero()) {
        p.trade.closedAt=at;
        finish(p);
        active.delete(key);
      }
    } else {
      p.cost=p.cost.mul(p.remaining).plus(qty.mul(price)).div(p.remaining.plus(qty));
      p.remaining=p.remaining.plus(qty);
      p.opened=p.opened.plus(qty.mul(price));
      p.total=p.total.plus(qty);
    }
  }
  function finish(p:Position) {
    const closedQty=p.total.minus(p.remaining);
    trades.push({...p.trade,qty:p.total.toNumber(),entry:p.opened.div(p.total).toNumber(),
      exit:closedQty.gt(0)?p.closed.div(closedQty).toNumber():null,
      gross:p.gross.toNumber(),fees:p.fees.toNumber(),funding:p.funding.toNumber(),
      pnl:p.gross.plus(p.funding).minus(p.fees).toNumber()});
  }
  for(const event of events.toSorted((a,b)=>a.at-b.at||order.compare(a.id,b.id))) {
    const long=active.get(event.symbol+':long'),short=active.get(event.symbol+':short');
    if('funding' in event) {
      const p=event.position==='long'?long:event.position==='short'?short:long&&short?undefined:long??short;
      if(p) p.funding=p.funding.plus(event.funding);
      else incomplete=true;
      continue;
    }
    const buy=event.side==='buy',open=buy?'long':'short',close=buy?'short':'long';
    const qty=new Decimal(event.qty),fee=new Decimal(event.fee),opposite=buy?short:long;
    const closed=event.closedSize!==undefined?new Decimal(event.closedSize):event.position?
      (event.position===close?qty:zero):opposite?Decimal.min(qty,opposite.remaining):zero;
    if(closed.gt(qty)||(closed.isZero()&&event.realized!==undefined&&!new Decimal(event.realized).isZero())) {
      incomplete=true;
      continue;
    }
    const closeFee=fee.mul(closed).div(qty);
    if(closed.gt(0)) apply(event,close,true,closed,closeFee);
    if(closed.lt(qty)) apply(event,open,false,qty.minus(closed),fee.minus(closeFee));
  }
  for(const p of active.values()) finish(p);
  return {trades,incomplete};
}

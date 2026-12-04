import {profile} from '../../packages/contracts/src/profile.ts';
import {ruleSchema} from '../../packages/contracts/src/settings.ts';
import type {RuleId,Settings} from '../../packages/contracts/src/settings.ts';
import type {Bar,Trade} from '../../packages/contracts/src/market.ts';
import type {MarketObservation} from '../../apps/server/src/exchanges/adapter.ts';

// Synthetic input, not a recording of an exchange. UTC, exactly on a 3m boundary.
export const epoch=1796256000000;
export const instrument='binance:usdt-perp:STAGEUSDT';
export const rules=ruleSchema.options;
export function only(rule:RuleId):Settings {
  const value=structuredClone(profile);
  for(const key of rules) value[key].enabled=key===rule;
  return value;
}
export function history(at=epoch):Bar[] {
  return Array.from({length:60},(_,i)=>({openAt:at-(60-i)*180000,open:'100',high:'100',low:'100',close:'100',
    turnover:'20000',quality:'complete',final:true,revision:0}));
}
export function trade(offset:number,price:string,turnover='1',id=String(offset)):Trade {
  return {kind:'trade',instrumentId:instrument,eventAt:epoch+offset,receivedAt:epoch+offset+1,
    tradeId:id,price,qtyBase:'1',source:'aggTrade',quality:'complete',quoteTurnover:turnover};
}
export function oi(offset:number,base:string):MarketObservation {
  return {kind:'oi',instrumentId:instrument,eventAt:epoch+offset,receivedAt:epoch+offset+1,
    point:{time:epoch+offset,base,mark:'20',markAt:epoch+offset}};
}
export function scenario(rule:RuleId) {
  const value=only(rule);
  let events:MarketObservation[];
  let offset:number;
  let evidence:Record<string,string>;
  if(rule==='volume') {
    events=[trade(1000,'100','399999'),trade(2000,'100','1'),trade(3000,'100','1')];
    offset=2000;evidence={turnover:'400000',base:'20000',multiple:'20'};
  } else if(rule.startsWith('price')||rule.startsWith('drop')) {
    const config=value[rule as 'price_fast'];
    offset=config.windowSec*1000;
    const down=rule.startsWith('drop'),slow=rule.endsWith('slow');
    const boundary=down?(slow?'90':'97'):(slow?'110':'103');
    events=[trade(0,'100'),trade(offset-1000,down?(slow?'90.01':'97.01'):(slow?'109.99':'102.99')),
      trade(offset,boundary),trade(offset+1000,boundary)];
    evidence={percent:(down?'-':'')+config.percent,price:boundary,reference:'100',threshold:config.percent};
  } else if(rule==='oi') {
    offset=900000;
    events=[oi(0,'125000'),oi(offset,'130000'),oi(offset+1000,'130000')];
    evidence={percent:'4',deltaUsdt:'100000'};
  } else if(rule==='liq') {
    offset=300000;
    events=[trade(0,'100'),trade(offset,'102'),oi(offset,'375000'),
      {kind:'liquidation',instrumentId:instrument,eventAt:epoch+offset,receivedAt:epoch+offset+1,
        point:{time:epoch+offset,long:'9000',short:'0'}},
      {kind:'liquidation',instrumentId:instrument,eventAt:epoch+offset,receivedAt:epoch+offset+2,
        point:{time:epoch+offset,long:'0',short:'6000'}}];
    evidence={total:'15000',oiPercent:'0.2',rangePercent:'2'};
  } else {
    // Keep an uninterrupted hour of actual trades and sufficient volume.
    offset=3600000;
    events=[oi(0,'500000'),trade(0,'100','60000')];
    for(let t=60000;t<offset;t+=60000) events.push(trade(t,'100','20000'));
    events.push(oi(offset,'515000'),trade(offset,'130','60000'),trade(offset+1000,'150'),trade(offset+2000,'135'));
    evidence={percent:'30',oiPercent:'3',deltaUsdt:'300000'};
  }
  return {rule,value,events,offset,evidence};
}

// Account labels are oracle annotations; the current engine has no accounts.
export const recipients={
  profiles:{anna:{percent:'3',cooldownSec:600},boris:{percent:'5',cooldownSec:0}},
  lifecycle:[{offset:0,action:'activate',profile:'anna'},{offset:0,action:'activate',profile:'boris'},
    {offset:240000,action:'deactivate',profile:'anna'}],
  events:[trade(0,'100'),trade(60000,'103'),trade(61000,'105'),trade(120000,'100'),
    trade(180000,'105'),trade(240000,'100'),trade(300000,'105')],
  expected:[{offset:60000,recipients:['anna']},{offset:61000,recipients:['boris']},
    {offset:180000,recipients:['boris']},{offset:300000,recipients:['boris']}],
};

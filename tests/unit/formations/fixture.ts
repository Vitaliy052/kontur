import type {Bar} from '../../../packages/contracts/src/market.ts';
export function bar(i:number,low=99,close=100,high=101,open=close):Bar{
  return {openAt:i*60000,open:String(open),close:String(close),high:String(high),low:String(low),
    turnover:'15000',quality:'complete',final:true,revision:0};
}

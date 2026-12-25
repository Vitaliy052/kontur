import {expect,it} from 'vitest';
import {anchorContext} from '../../../tools/formations/compare.ts';
import {assigned,checkSplit,type Rating} from '../../../tools/formations/labels.ts';
import type {Pivot} from '../../../packages/contracts/src/formations.ts';
import type {Row} from '../../../apps/server/src/market/formations/pivots.ts';

const row=(close:number):Row=>({low:close-1,high:close+1,at:0,top:close,bottom:close,close,atr:1,turnover:1});
const support:Pivot={i:16,price:100,side:'support',at:960000,confirmed:18,knownAt:1140000,reaction:2};
it('measures the incoming leg, ignores the future, accepts a second bottom or high',()=>{
  const past=[row(93),...Array(15).fill(row(105)),row(101)];
  const context=anchorContext(past,support);
  expect(context?.incomingATR).toBe(5);
  expect(context?.review).toBe(false);
  expect(anchorContext([...past,row(140)],support)).toEqual(context);
  const highs=[row(107),...Array(15).fill(row(95)),row(99)];
  expect(anchorContext(highs,{...support,side:'resistance'})).toEqual(context);
  expect(anchorContext(past.map(()=>row(101)),support)?.review).toBe(true);
  expect(anchorContext(past,{...support,i:10})).toBeNull();
});
const shot={label:'A01',viewHash:'old',snapshot:{instrument:'BTC',id:'s',version:'a',asOf:100,line:{a:{at:50}}}};
const rating:Rating={label:'A01',viewHash:'old',version:'a',decision:'keep',by:'owner'};
it('keeps unrated or replaced shots unlabelled and separates reviewers',()=>{
  expect(assigned([shot],[],'owner')).toEqual([]);
  expect(assigned([shot],[rating],'assistant')).toEqual([]);
  expect(assigned([shot],[{...rating,version:'b'}],'owner')).toEqual([]);
  expect(assigned([shot],[{...rating,viewHash:'new'}],'owner')).toEqual([]);
  expect(assigned([shot,shot],[rating],'owner')).toHaveLength(1);
});
it('does not count two views of one move or admit it into holdout',()=>{
  const next={...shot,label:'B01',snapshot:{...shot.snapshot,id:'x',asOf:115}};
  expect(()=>checkSplit([shot],[next])).toThrow();
  expect(()=>checkSplit([shot],[{...next,snapshot:{...next.snapshot,instrument:'ETH'}}])).not.toThrow();
  expect(assigned([shot,next],[rating,{...rating,label:'B01'}],'owner')).toHaveLength(1);
});

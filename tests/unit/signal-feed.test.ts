import {it,expect} from 'vitest';
import {signalRetentionMs,type Signal} from '../../packages/contracts/src/wire.ts';
import {updateFeed} from '../../apps/web/src/features/screener/use-signal-feed.ts';

const signal=(i:number,ruleId:Signal['ruleId']='volume')=>({id:String(i),seq:i,marketAt:i,instrumentId:'a',ruleId} as Signal);

it('removes expired signals and alternatives at the server retention boundary without rerendering unchanged feeds',()=>{
  const initial=updateFeed({recent:[],screenerSignals:[]},
    {type:'snapshot',signals:[signal(4),signal(1)],signalAlternatives:[signal(2,'oi')]});
  expect(initial.screenerSignals.map(s=>s.seq)).toEqual([4,2,1]);
  const clean=updateFeed(initial,{type:'expire',now:signalRetentionMs+2});
  expect(clean.screenerSignals.map(s=>s.seq)).toEqual([4,2]);
  expect(clean.recent.map(s=>s.seq)).toEqual([4]);
  expect(updateFeed(clean,{type:'expire',now:signalRetentionMs+2})).toBe(clean);
  const added=updateFeed(clean,{type:'signal',signal:signal(5)});
  expect(added.screenerSignals.map(s=>s.seq)).toEqual([5,2]);
  expect(added.recent.map(s=>s.seq)).toEqual([5,4]);
});

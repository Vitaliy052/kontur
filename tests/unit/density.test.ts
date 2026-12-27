import {describe,test,expect} from 'vitest';
import {densityDefaults as defaults,densitySchema,storedDensitySchema,type DensityCandidate} from '../../packages/contracts/src/density.ts';
import {MirrorCache,OrderBook,threshold,type Target,type Diff} from '../../apps/server/src/market/density/book.ts';
import {distanceLimit,rankBook} from '../../apps/server/src/market/density/ranking.ts';
import type {Instrument} from '../../packages/contracts/src/market.ts';
import {broadActivity,rotate,Tape} from '../../apps/server/src/market/density/selection.ts';
import {DensityService} from '../../apps/server/src/market/density/service.ts';
import type {Observation} from '../../apps/server/src/market/density/observations.ts';
import {binanceTrade} from '../../apps/server/src/exchanges/binance/normalize.ts';
const c={...defaults,neighbors:3,distance:10,ageSec:1,pullPct:2,refillPct:25,mergeTicks:0};
const target:Target={symbol:'INITUSDT',tick:1,flow:{bid:60000,ask:900000,fills:[]}};
function book(){
  const rows=(ask:boolean)=>Array.from({length:10},(_,i):[string,string]=>[String(ask?101+i:100-i),i===0?'2800':'1']);
  return new OrderBook({lastUpdateId:9,bids:rows(false),asks:rows(true)},target,c);
}
const diff=(u:number,b:Diff['b']=[],a:Diff['a']=[]):Diff=>({u,pu:u-1,U:u,s:'INITUSDT',E:0,b,a});
describe('Binance order book',()=>{
  test('sample records zero size and a delayed trade on the correct side using exchange time',()=>{
    const order=book(),cfg={...c,ageSec:0,flowSec:0,approach:.6};
    order.update(target,cfg,2800);
    order.push({...diff(9),E:1000},2800);
    const read=(now:number)=>{
      const evidence:Observation[]=[];
      order.ranked(now,[],evidence);
      return evidence;
    };
    const [bid,ask]=read(2800);
    expect(bid).toMatchObject({near:1000,id:expect.stringContaining('/bid/')});
    order.push({...diff(10,[['100','0']],[['101','1']]),E:1500},3300);
    expect(read(3800)).toEqual([expect.objectContaining({zero:1500}),expect.objectContaining({zero:undefined})]);
    order.update({...target,flow:{...target.flow,fills:[[100,100,false,1300],[100,100,true,990],[100,100,true,1600]]}},cfg,3900);
    expect(read(4000)[0].touch).toBeUndefined();
    order.update({...target,flow:{...target.flow,fills:[[100,100,true,1475]]}},cfg,4100);
    expect(read(4800)).toEqual([{...bid,zero:1500,touch:1475},ask]);
    expect(read(7000)).toEqual([]);
  });
  test('enforces the 150k minimum before merging and upgrades saved settings',()=>{
    for(const mode of ['auto','fixed'] as const){
      const legacy={...c,mode,floor:20000,fixed:100000};
      expect(threshold(legacy,0,1)).toBe(150000);
      expect(densitySchema.safeParse({...c,[mode==='auto'?'floor':'fixed']:149999}).success).toBe(false);
      expect(storedDensitySchema.parse(legacy)).toMatchObject({floor:150000,fixed:150000,mode});
      expect(storedDensitySchema.parse({...c,fixed:250000}).fixed).toBe(250000);
    }
    const order=book();order.update(target,{...c,mergeTicks:1},0);
    order.push(diff(9,[['100','1499.99'],['99','1400']]),0);
    expect(order.report(1100)).toEqual([]);
    order.push(diff(10,[['100','1500']]),1200);
    expect(order.report(2300)).toMatchObject([{price:100,amount:150000,count:1}]);
  });
  test('tracks near-price persistence and resets that evidence for a new distance',()=>{
    const order=book(),near={...c,holdDistance:1};
    order.update(target,near,0);
    order.push(diff(9),100);
    order.push(diff(10),5100);
    expect(order.report(5100)[0].heldSec).toBe(5);
    order.update(target,c,5200);
    expect(order.report(5200)[0].heldSec).toBe(0);
  });
  test('compares the maker filter on identical data without changing live memory or the per-coin cap',()=>{
    const order=book(),cfg={...c,ageSec:0,flowSec:0,minScore:0,perCoin:1};
    order.update(target,cfg,1000);
    order.push(diff(9),1000);
    const control:string[]=[];
    const ranked=order.ranked(1000,control);
    expect(ranked.levels).toHaveLength(0);
    expect(control).toEqual([ranked.hidden[0].id]);
    order.push(diff(10,[],[['101','1']]),2000);
    expect(order.ranked(2000).hidden).toMatchObject([{reason:'mirrorMemory',memoryLeftSec:59}]);
    order.update(target,{...cfg,minScore:100},3000);
    const strict:string[]=[];
    order.ranked(3000,strict);
    expect(strict).toEqual([]);
  });
  test('retains the surviving side, but a replacement on the same price starts clean',()=>{
    const order=book(),cfg={...c,ageSec:0,flowSec:0,minScore:0,perCoin:0};
    order.update(target,cfg,1000);
    order.push(diff(9),1000);
    expect(order.ranked(1000).hidden.map(l=>l.reason)).toEqual(['mirror','mirror']);
    order.push(diff(10,[],[['101','1']]),2000);
    expect(order.ranked(2000).hidden).toMatchObject([{side:'bid',reason:'mirrorMemory',memoryLeftSec:59}]);
    order.push(diff(11,[['100','1']]),3000);
    order.push(diff(12,[['100','2900']]),4000);
    expect(order.ranked(4000).levels).toMatchObject([{price:100,since:4000}]);
    order.push(diff(13,[],[['101','2800']]),5000);
    expect(order.ranked(5000).hidden).toHaveLength(2);
    order.push(diff(14,[],[['101','1']]),6000);
    order.update(target,{...cfg,mirrorTolerance:10},6000);
    expect(order.ranked(6000).levels).toHaveLength(1);
  });
  test('remembers each member of a mirrored zone when its leading price disappears',()=>{
    const order=book(),cfg={...c,ageSec:0,flowSec:0,mergeTicks:1,minScore:0,perCoin:0};
    order.update(target,cfg,0);
    order.push(diff(9,[['100','2000'],['99','2000']],[['101','3900']]),1000);
    expect(order.ranked(1000).hidden.map(l=>l.reason)).toEqual(['mirror','mirror']);
    order.push(diff(10,[['100','1']], [['101','1']]),2000);
    expect(order.ranked(2000).hidden).toMatchObject([{price:99,reason:'mirrorMemory',memoryLeftSec:59}]);
    expect(order.ranked(61000).levels).toMatchObject([{price:99}]);
  });
  test('memory survives snapshot recovery and expires from the last real match',()=>{
    const memory=new Map<number,number>(),cfg={...c,ageSec:0,flowSec:0,minScore:0};
    const side=(p:number,step:number):Diff['a']=>[0,1,2,3].map(i=>[String(p+i*step),i?'1':'2800']);
    const snapshot={lastUpdateId:9,bids:side(100,-1),asks:side(101,1)};
    const first=new OrderBook(snapshot,target,cfg,memory);
    first.push(diff(9),1000);
    expect(first.ranked(1000).hidden).toHaveLength(2);
    const recovered=new OrderBook(snapshot,target,cfg,memory);
    recovered.push(diff(9,[],[['101','1']]),5000);
    expect(recovered.ranked(5000).hidden).toMatchObject([{price:100,reason:'mirrorMemory',memoryLeftSec:56}]);
    expect(recovered.ranked(61000).levels).toHaveLength(1);
  });
  test('rotated symbols retain only unexpired mirror evidence until taken once',()=>{
    const cache=new MirrorCache();
    cache.release('AAA',new Map([[100,1000],[-101,2000]]));
    cache.release('BBB',new Map([[100,3000]]));
    cache.expire(61000,60);
    expect(cache.take('AAA')).toEqual(new Map([[-101,2000]]));
    expect(cache.take('AAA').size).toBe(0);
    cache.clear();
    expect(cache.take('BBB').size).toBe(0);
  });
  test('compares executions with the actual dip despite clock skew and delayed delivery',()=>{
    for(const at of [1100,2050,2300]){
      const order=book();
      order.push({...diff(9),E:1000},2800);
      order.push({...diff(10,[['100','1700']]),E:2000},3800);
      order.push({...diff(11,[['100','2800']]),E:2100},3900);
      order.executions([[100,110000,true,at]],4600);
      order.push({...diff(12),E:2900},4700);
      expect(order.report(4700)[0].refills).toBe(at===2050?1:0);
    }
  });
  test('corrects a relocation after slow delivery using the exchange removal time',()=>{
    const order=book();
    order.push({...diff(9),E:1000},2800);
    order.push({...diff(10,[['100','0'],['99','2800']],[['100','1']]),E:3000},4800);
    expect(order.report(5900)[0].moves).toBe(1);
    order.executions([[100,280000,true,2900]],8000);
    expect(order.report(8100)[0].moves).toBe(0);
  });
  test('flushes full execution batches without dropping distinct timestamps',()=>{
    const tape=new Tape();
    const trade=binanceTrade(JSON.stringify({e:'aggTrade',s:'INITUSDT',p:'100',q:'1',a:1,T:10000,m:true}),10000)!;
    let count=0;
    for(let i=0;i<20001;i++)count+=tape.observe({...trade,eventAt:10000+i},true)?.length??0;
    expect(count).toBe(20000);
    expect(tape.take()).toEqual([[100,100,true,30000]]);
  });
  test('a late fill invalidates an already matched relocation',()=>{
    const order=book();
    order.push(diff(9),100);
    order.push(diff(10,[['100','0'],['99','2800']],[['100','1']]),3000);
    order.update({...target,flow:{...target.flow,fills:[[100,280000,true]]}},c,4100);
    expect(order.report(4200)[0].moves).toBe(0);
  });
  test('a tiny new trade cannot revive old fills to confirm a refill',()=>{
    const order=book();order.push(diff(9),0);
    order.update({...target,flow:{...target.flow,fills:[[100,50000,true]]}},c,3000);
    order.push(diff(10),3100);
    order.push(diff(11,[['100','2000']]),70000);
    order.update({...target,flow:{...target.flow,fills:[[100,1,true]]}},c,70100);
    order.push(diff(12,[['100','2800']]),70200);
    expect(order.report(70200)[0].refills).toBe(0);
  });
  test('matches replacements moving with the spread before confirmation and expires old moves',()=>{
    for(const end of [5100,45000]){
      const order=book();
      order.push(diff(9),100);
      order.push(diff(10,[['100','0'],['99','2800']],[['100','1']]),3000);
      order.push(diff(11,[['99','0'],['98','2800']],[['99','1']]),end);
      const rows=order.report(end+30000);
      expect(rows[0].moves).toBe(end===5100?2:1);
      const result=rankBook(rows,{...c,minScore:0},end+30000);
      expect(result.hidden.map(l=>l.reason)).toEqual(end===5100?['following']:[]);
      expect(order.report(end+31001)[0].moves).toBe(0);
    }
  });
  test('does not count a new amount without a change of mid-price as following',()=>{
    const order=book();order.push(diff(9),0);
    order.push(diff(10,[['100','1'],['99','2800']]),5000);
    expect(order.report(6100)[0].moves).toBe(0);
  });
  test('exposes only synchronized persistent levels and detects a gap',()=>{
    const order=book();
    order.push(diff(8),0);
    expect(order.synced).toBe(false);
    order.push(diff(9),100);
    expect(order.report(1099)).toHaveLength(0);
    expect(order.report(1100)).toMatchObject([{side:'bid',price:100,threshold:150000,amount:280000}]);
    order.push(diff(10,[['100','0']]),1200);
    expect(order.report(1200)).toHaveLength(0);
    expect(()=>order.push(diff(12),1300)).toThrow('gap');
  });
  test('uses the maximum, fixed ignores flow, both respect neighbors',()=>{
    expect(threshold(c,1200000,4)).toBe(400000);
    expect(threshold({...c,mode:'fixed'},1200000,4)).toBe(150000);
    expect(threshold({...c,mode:'fixed'},0,20000)).toBe(160000);
    expect(densitySchema.safeParse({...c,limit:1,pins:['AUSDT','BUSDT']}).success).toBe(false);
    expect(densitySchema.safeParse({...c,lines:0}).success).toBe(false);
  });
  test('does not backdate an interrupted order, counts only traded refills',()=>{
    const order=book();order.push(diff(9),0);
    order.push(diff(10,[['100','1700']]),2000);
    order.push(diff(11,[['100','2800']]),2100);
    expect(order.report(2100)[0].refills).toBe(0);
    order.push(diff(12,[['100','1']]),2200);
    order.push(diff(13,[['100','2800']]),3000);
    expect(order.report(3999)).toHaveLength(0);
    order.push(diff(14,[['100','1700']]),4500);
    order.update({...target,flow:{...target.flow,fills:[[100,110000,true]]}},c,4600);
    order.push(diff(15,[['100','2750']]),4700);
    expect(order.report(4700)[0]).toMatchObject({refills:1,since:3000});
  });
  test('merges adjacent confirmed prices without crossing sides',()=>{
    const order=book();order.update(target,{...c,mergeTicks:1},0);
    order.push(diff(9,[['99','1800']]),0);
    expect(order.report(1100)).toMatchObject([{count:2,amount:458200,price:100,threshold:300000}]);
  });
  test('demotes repeated near-price disappearances after allowing delayed trades',()=>{
    const order=book();
    order.push(diff(9),1000);
    order.push(diff(10,[['100','0']]),4000);
    order.push(diff(11,[['100','2800']]),4200);
    order.push(diff(12,[['100','0']]),6000);
    order.push(diff(13,[['100','2800']]),6200);
    order.push(diff(14),8100);
    expect(order.report(8100)[0].demoted).toBe(true);
  });
  test('excludes BTC and ETH before collecting trades and accepting manual pins',()=>{
    const pins=['BTCUSDT','ETHUSDT','ETHFIUSDT','INITUSDT'];
    for(const schema of [storedDensitySchema,densitySchema]){
      expect(schema.parse({...c,limit:2,pins}).pins).toEqual(['ETHFIUSDT','INITUSDT']);
    }
    const service=new DensityService({rest:'https://example.test',url:'ws://localhost',native:async()=>[]});
    const instruments=pins.map(symbol=>({symbol,id:'binance:usdt-perp:'+symbol} as Instrument));
    service.catalogue(instruments,1000);
    expect(service.list(1000).total).toBe(2);
    expect(instruments).toHaveLength(4);
    service.close();
  });
  test('keeps pins, rotates after grace and drops unavailable symbols',()=>{
    const settings={...c,limit:2,pins:['AUSDT']};
    const available=new Set(['AUSDT','BUSDT','CUSDT']);
    const first=rotate(['BUSDT'],new Map(),available,0,settings);
    expect([...rotate(['CUSDT'],first,available,590000,settings).keys()]).toEqual(['AUSDT','BUSDT']);
    expect([...rotate(['CUSDT'],first,available,600000,settings).keys()]).toEqual(['AUSDT','CUSDT']);
    available.delete('BUSDT');
    expect([...rotate(['CUSDT'],first,available,1000,settings).keys()]).toEqual(['AUSDT','CUSDT']);
  });
  test('fills broad slots from actual trades before chart history, never displacing a pin or an In Play leader',()=>{
    const tape=new Tape(),item={symbol:'INITUSDT',turnover24h:'3500000'} as Instrument;
    for(const t of [10000,30000,40000,50000,60000,69000]){
      const raw=JSON.stringify({e:'aggTrade',s:'INITUSDT',p:'100',q:'1',a:t,T:t,m:false});
      tape.observe(binanceTrade(raw,t+100)!,false);
    }
    const relaxed={...defaults,minuteTurnover:500,minuteTrades:5};
    expect(broadActivity(item,undefined,tape,70001,defaults)).toBeUndefined();
    expect(broadActivity(item,undefined,tape,70001,relaxed)?.symbol).toBe('INITUSDT');
    expect(broadActivity(item,undefined,tape,70001,{...relaxed,scope:'strict'})).toBeUndefined();
    expect(broadActivity(item,undefined,tape,70001,{...relaxed,minuteTrades:7})).toBeUndefined();
    expect(broadActivity(item,undefined,tape,70001,{...relaxed,minuteTurnover:601})).toBeUndefined();
    expect(broadActivity(item,undefined,tape,100001,relaxed)).toBeUndefined();
    const available=new Set(Array.from({length:220},(_,i)=>'COIN'+i+'USDT'));
    const all=[...available],settings={...defaults,pins:[all[219]]};
    const first=rotate(all,new Map(),available,0,settings);
    expect(first.size).toBe(150);
    const next=rotate([all[218],...all.slice(0,218)],first,available,60000,settings,1);
    expect(next.size).toBe(150);
    expect([...next.keys()].slice(0,2)).toEqual([all[219],all[218]]);
    expect(densitySchema.safeParse({...settings,limit:250}).success).toBe(true);
    expect(densitySchema.safeParse({...settings,limit:251}).success).toBe(false);
  });
  test('tracks highs and lows inside completed seconds only, including multiple trades per second',()=>{
    const tape=new Tape();
    for(const [T,p] of [[9999,80],[10000,100],[10999,101],[69999,100],[70000,105]]){
      const raw=JSON.stringify({e:'aggTrade',s:'INITUSDT',p:String(p),q:'1',a:T,T,m:false});
      tape.observe(binanceTrade(raw,T+100)!,true);
    }
    expect(tape.rangePct(70000,1)).toBeCloseTo(1);
    expect(tape.rangePct(71000,1)).toBeCloseTo(5);
    expect(tape.rangePct(131000,1)).toBe(0);
  });
  test('matches aggressor flow with the opposite resting side',()=>{
    const tape=new Tape();
    for(const m of [true,false]){
      const raw=JSON.stringify({e:'aggTrade',s:'INITUSDT',p:'100',q:m?'4':'3',a:1,T:10000,m});
      tape.observe(binanceTrade(raw,10100)!,true);
    }
    expect(tape.read(69000,5)).toEqual({bid:400,ask:300,trades:2});
    expect(tape.take()).toEqual([[100,400,true,10000],[100,300,false,10000]]);
    expect(tape.take()).toEqual([]);
  });
});

describe('density quality',()=>{
  const config={...c,minScore:0,perCoin:0};
  const candidate=(offset:number,amount=450000):DensityCandidate=>({
    id:String(offset),instrument:'binance:usdt-perp:INITUSDT',side:offset>0?'ask':'bid',price:100+offset,
    amount,distance:Math.abs(offset),since:0,threshold:150000,ratio:40,heldSec:5,refills:1,
    moves:0,flow:100000,demoted:false,count:1,
  });
  test('limits reach by volatility, current motion and both absolute caps',()=>{
    expect(distanceLimit(c,.075,1).maxDistance).toBe(.075);
    expect(distanceLimit(c,2,.16).maxDistance).toBe(.2);
    expect(distanceLimit(c,null,.16).maxDistance).toBe(.2);
    expect(distanceLimit(c,null,0).maxDistance).toBe(0);
    expect(distanceLimit(c,3,2).maxDistance).toBe(1.5);
    expect(distanceLimit({...c,distance:.5},3,2).maxDistance).toBe(.5);
    expect(distanceLimit({...c,natrMultiple:2,rangeMultiple:2},.2,.3).maxDistance).toBe(.4);
    expect(storedDensitySchema.parse({...c,adaptiveDistance:undefined}).adaptiveDistance).toBe(true);
    expect(densitySchema.safeParse({...c,rangeMinutes:16}).success).toBe(false);
  });
  test('checks mirrors before reach and lets a closer eligible wall take the display slot',()=>{
    const rows=[candidate(-1),candidate(.9),candidate(2),candidate(.2,200000)];
    const cfg={...config,perCoin:1};
    const reach=distanceLimit(cfg,.2,1);
    const result=rankBook(rows,cfg,10000,reach);
    expect(result.hidden.map(h=>h.reason)).toEqual(['mirror','mirror','distance']);
    expect(result.levels).toMatchObject([{distance:.2,reach}]);
    expect(rankBook(rows,{...cfg,adaptiveDistance:false},10000,reach).levels[0].distance).toBe(2);
  });
  test('rejects mirror pairs only for similar distance AND value, with adjustable tolerances',()=>{
    const pair=[candidate(-1),candidate(.9,360000)];
    expect(rankBook(pair,config,1000).hidden.map(l=>l.reason)).toEqual(['mirror','mirror']);
    for(const patch of [{sizeTolerance:19},{mirrorTolerance:9},{mirror:false},{makerFilter:false}]){
      expect(rankBook(pair,{...config,...patch},1000).levels).toHaveLength(2);
    }
  });
  test('keeps the 1000PEPE pair hidden after a price shift and only renews on actual symmetry',()=>{
    const memory=new Map<string,number>(),cfg={...config,perCoin:1};
    const reach=distanceLimit(cfg,.276,.266);
    const bid=candidate(-.298,214957),ask=candidate(.288,226863);
    const shifted=[{...bid,distance:.329},{...ask,distance:.257,amount:226887}];
    const run=(rows:DensityCandidate[],now:number)=>rankBook(rows,cfg,now,reach,memory);
    expect(run([bid,ask],1000).hidden.map(h=>h.reason)).toEqual(['mirror','mirror']);
    const after=run(shifted,9000);
    expect(after.levels).toEqual([]);
    expect(after.hidden).toHaveLength(2);
    for(const l of after.hidden)expect(l).toMatchObject({reason:'mirrorMemory',memoryLeftSec:52});
    expect(run([...shifted,candidate(.12,150000)],10000).levels[0].distance).toBe(.12);
    run([bid,ask],31000);
    expect(run(shifted,90999).hidden[0]).toMatchObject({reason:'mirrorMemory',memoryLeftSec:1});
    expect(run(shifted,91000).levels.map(l=>l.id)).toEqual([ask.id]);
    expect(memory.size).toBe(0);
  });
  test('validates memory duration, honours live edits and clears disabled filters',()=>{
    expect(storedDensitySchema.parse({...config,mirrorMemorySec:undefined}).mirrorMemorySec).toBe(60);
    for(const n of [-1,.5,3601])expect(densitySchema.safeParse({...config,mirrorMemorySec:n}).success).toBe(false);
    const pair=[candidate(-1),candidate(1)],one=pair.slice(0,1);
    for(const patch of [{mirrorMemorySec:0},{mirror:false},{makerFilter:false}]){
      const memory=new Map<string,number>();
      rankBook(pair,config,1000,undefined,memory);
      expect(rankBook(one,{...config,...patch},1500,undefined,memory).levels).toHaveLength(1);
      expect(rankBook(one,config,2000,undefined,memory).levels).toHaveLength(1);
    }
    const memory=new Map<string,number>();
    expect(rankBook(pair,{...config,mirrorMemorySec:0},1000,undefined,memory).hidden[0].reason).toBe('mirror');
    expect(memory.size).toBe(0);
    rankBook(pair,config,2000,undefined,memory);
    expect(rankBook(one,{...config,mirrorMemorySec:5},7000,undefined,memory).levels).toHaveLength(1);
  });
  test('recognizes similarly spaced one-sided ladders, without removing a separate level',()=>{
    const rows=[candidate(1),candidate(2),candidate(3.1),candidate(5)];
    expect(rankBook(rows,config,1000).levels.map(l=>l.price)).toEqual([105]);
    for(const patch of [{ladderSize:4},{stepTolerance:3},{ladder:false}]){
      expect(rankBook(rows,{...config,...patch},1000).levels).toHaveLength(4);
    }
  });
  test('scales weights to 100 and applies penalty, score threshold and global per-coin cap in order',()=>{
    const strong=candidate(1),weak={...candidate(-3),demoted:true},low={...candidate(4),refills:0,heldSec:0,demoted:true};
    const result=rankBook([weak,strong,low],defaults,180000);
    expect(result.levels).toMatchObject([{score:100,price:101}]);
    expect(result.hidden).toMatchObject([{score:70,reason:'limit'},{score:50,reason:'score'}]);
    const noWeights={...config,strengthWeight:0,ratioWeight:0,largestWeight:0,ageWeight:0,flowWeight:0,holdWeight:0,refillWeight:0};
    expect(densitySchema.safeParse(noWeights).success).toBe(false);
    expect(rankBook([strong],{...noWeights,ageWeight:5,minScore:50},90000).levels[0].score).toBe(50);
    expect(rankBook([{...strong,flow:0}],{...noWeights,flowWeight:1},90000).levels[0].score).toBe(0);
  });
});

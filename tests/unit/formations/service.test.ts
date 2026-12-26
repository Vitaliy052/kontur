import {it,expect,vi} from 'vitest';
import {FormationService} from '../../../apps/server/src/market/formations/service.ts';
import {Minutes} from '../../../apps/server/src/market/formations/minutes.ts';
import {advanceDetector,newDetector} from '../../../apps/server/src/market/formations/detector.ts';
import {swing,trendDefaults} from '../../../packages/contracts/src/formations.ts';
import {bar} from './fixture.ts';
import type {Trade} from '../../../packages/contracts/src/market.ts';
const id='binance:usdt-perp:BTCUSDT',minute=60000;
function trade(i:number,price='110',offset=1):Trade{
  return {instrumentId:id,kind:'trade',eventAt:i*minute+offset,receivedAt:i*minute+offset,tradeId:i+'-'+offset,
    price,source:'aggTrade',quality:'complete',quoteTurnover:'10',qtyBase:'1'};
}
const history=Array.from({length:80},(_,i)=>{
  const price=100+i*0.1,d=i<40?40-i:Math.min(Math.abs(i-40),Math.abs(i-60),Math.abs(i-78),6);
  return bar(i,price+d,price+d+0.4,price+d+1.11,price+d+0.2);
});
it('orders trades and never extends a minute across a gap',()=>{
  const m=new Minutes();
  m.observe(trade(1,'8',3));m.observe(trade(1,'9',2));m.observe(trade(1,'8',3));
  expect(m.current).toMatchObject({open:'9',close:'8',turnover:'20'});
  expect(m.observe(trade(2))).toMatchObject({openAt:minute,final:true});
  expect(m.observe(trade(1,'7',4))).toBe('gap');
  expect(m.observe(trade(5))).toBe('gap');
});
it('hydrates once, updates approach to confirmed, hides stale data and isolates a disconnect',async()=>{
  const load=vi.fn(async()=>history.slice(0,78));
  const service=new FormationService(load);
  service.catalogue([{id,turnover24h:'20000000'}],78*minute);
  service.start(id,78*minute);
  service.observe(trade(78,'107.8'));
  await service.tick(78*minute+4000);
  await service.tick(78*minute+6000);
  expect(load).toHaveBeenCalledTimes(1);
  expect(service.list(78*minute+6000).items.map(x=>x.stage)).toContain('approach');
  service.observe(trade(78,'108.2',2));service.observe(trade(79,'109.3'));
  service.observe(trade(80,'109.4'));
  await service.drain();
  expect(service.list(80*minute+5).items).toContainEqual(expect.objectContaining({stage:'formed',restored:false}));
  expect(service.bars(id)?.at(-1)?.close).toBe('109.4');
  expect(service.list(83*minute).items).toEqual([]);
  service.drop(id);
  expect(service.bars(id)).toBeUndefined();
});
it('reuses closed-minute contacts without freezing live distance or mixing browser filters',async()=>{
  const service=new FormationService(async()=>history.slice(0,78));
  service.catalogue([{id,turnover24h:'20000000'}],78*minute);
  service.start(id,78*minute);
  service.observe(trade(78,'107.8'));
  await service.tick(78*minute+4000);
  const a=service.list(78*minute+5000).items[0];
  expect(a.stage).toBe('approach');
  expect(service.list(78*minute+5001,trendDefaults,{min:999,max:1000,distance:3,score:0,contacts:2}).items).toEqual([]);
  service.observe(trade(78,'107.81',5100));
  const b=service.list(78*minute+5200).items.find(x=>x.id===a.id)!;
  expect(b.contacts).toBe(a.contacts);
  expect(b.distance).not.toBe(a.distance);
  expect(b.updatedAt).toBe(78*minute+5100);
  service.observe(trade(78,'108.2',6000));
  service.observe(trade(79,'109.3'));
  service.observe(trade(80,'109.4'));
  await service.drain();
  const c=service.list(80*minute+5).items.find(x=>x.id===a.id)!;
  expect(c.contacts).not.toBe(a.contacts);
  expect(c.stage).toBe('formed');
  expect(service.list(80*minute+6).items.find(x=>x.id===a.id)!.points).toBe(c.points);
});
it('retries an incomplete but contiguous tail without losing live candles',async()=>{
  const load=vi.fn(async()=>history).mockResolvedValueOnce(history.slice(72,78));
  const service=new FormationService(load);
  service.start(id,78*minute);
  service.observe(trade(78));
  await service.tick(78*minute+4000);
  expect(service.closedMinutes(id)).toHaveLength(6);
  service.observe(trade(79));
  await service.tick(79*minute+4000);
  expect(load).toHaveBeenCalledTimes(1);
  service.observe(trade(80));
  await service.tick(80*minute+4000);
  expect(load).toHaveBeenCalledTimes(2);
  expect(service.closedMinutes(id)).toHaveLength(80);
  expect(service.bars(id)?.at(-1)?.openAt).toBe(80*minute);
});
it('waits out a partial first minute, discards broken lines and retries a failed backfill',async()=>{
  const load=vi.fn(async()=>history.slice(0,78)).mockRejectedValueOnce(Error('timeout'));
  const service=new FormationService(load);
  service.start(id,75*minute+1000);
  service.observe(trade(75,'110',2000));
  await service.tick(75*minute+4000);
  expect(load).not.toHaveBeenCalled();
  service.observe(trade(76));
  await service.tick(76*minute+4000);
  expect(service.list(76*minute+5000).coverage.binance.failed).toBe(1);
  service.observe(trade(77));service.observe(trade(78,'107.8'));
  await service.tick(78*minute+4500);
  expect(service.list(78*minute+5000).items.some(i=>i.restored)).toBe(true);
  service.observe(trade(78,'101',5200));
  expect(service.list(78*minute+5400).items).toEqual([]);
  service.observe(trade(79,'108.4'));
  await service.drain();
  expect(service.list(79*minute+300).items).toEqual([]);
  service.observe(trade(77,'109',4));
  expect(service.list(79*minute+500).coverage.binance.ready).toBe(0);
});
it('does not resurrect a removed stream from a pending load or request history in local mode',async()=>{
  let done!:(data:typeof history)=>void;
  let local=true;
  const load=vi.fn(()=>new Promise<typeof history>(r=>done=r));
  const service=new FormationService(load,()=>local);
  service.start(id,80*minute);
  service.observe(trade(80));
  await service.tick(80*minute+4000);
  expect(load).not.toHaveBeenCalled();
  local=false;
  const task=service.tick(80*minute+5000);
  service.drop(id);done(history);await task;
  expect(service.bars(id)).toBeUndefined();
});
it('publishes the closed trend only for a live liquid stream, ignoring the open candle',async()=>{
  const candles=Array.from({length:80},(_,i)=>bar(i,99.9+i*.1,100+i*.1,100.1+i*.1,99.9+i*.1));
  const service=new FormationService(async()=>candles);
  service.catalogue([{id,turnover24h:'20000000'}],80*minute);
  service.start(id,80*minute);
  service.observe(trade(80,'108'));
  await service.tick(80*minute+4000);
  const trends=service.list(80*minute+5000).trends;
  expect(trends).toMatchObject([{instrument:id,age:79,stage:'active',direction:'up',turnover24h:2e7,turnover15:225000}]);
  service.observe(trade(80,'90',6000));
  expect(service.list(80*minute+7000).trends).toEqual(trends);
  expect(service.list(82*minute).trends).toEqual([]);
  service.observe(trade(82,'90'));
  expect(service.list(82*minute+5000).trends).toEqual([]);
});
it('retains the first qualifying close across stage changes, independently for each set of filters',async()=>{
  const service=new FormationService(async()=>[],()=>true);
  service.start(id,0);
  const append=(i:number,close:number)=>{
    for(const [j,p] of [close-.2,close+.2,close].entries())
      service.observe({...trade(i,String(p),j+1),quoteTurnover:'20000'});
  };
  for(let i=0;i<80;i++){
    service.catalogue([{id,turnover24h:i<71?'4000000':'12000000'}],i*minute);
    append(i,i<50?100+.2*Math.sin(i):100+(i-50)*.3);
    await service.drain();
  }
  const first=(filters=trendDefaults)=>service.list(79*minute+20,filters).trends[0].firstSeen;
  const seen=first();
  expect(seen).toBeGreaterThan(50*minute);
  expect(seen).toBeLessThan(71*minute);
  expect(first({...trendDefaults,surge:false})).toBe(71*minute);
  expect(first({...trendDefaults,move:6})).toBeGreaterThan(seen!);
  expect(first({...trendDefaults,move:20})).toBeNull();
  append(80,105);append(81,104);
  await service.drain();
  expect(service.list(81*minute+20).trends[0]).toMatchObject({stage:'pullback',firstSeen:seen,restored:false});
});
it('replays the initial window without using future turnover or backdating to the price low',async()=>{
  const bars=Array.from({length:1980},(_,i)=>{
    const c=i<1900?100+.1*Math.sin(i):100+(i-1900)*.15;
    return {...bar(i,c-.2,c,c+.2,c-.1),turnover:i<1930?'6000':'60000'};
  });
  const service=new FormationService(async(_,end,n)=>bars.slice(end/minute-n,end/minute));
  service.catalogue([{id,turnover24h:'12000000'}],1980*minute);
  service.start(id,1980*minute);
  service.observe(trade(1980,'112'));
  await service.tick(1980*minute+5000);
  const trend=service.list(1980*minute+5001).trends[0];
  // 1440 × 6000 + 26 × (60000 - 6000) first crosses 10M at this close.
  expect(trend).toMatchObject({firstSeen:1956*minute,restored:true});
  expect(trend.startAt).toBeLessThan(trend.firstSeen!);
  expect(service.list(1980*minute+5002,{...trendDefaults,move:10}).trends[0].firstSeen).toBeGreaterThan(trend.firstSeen!);
});
it('keeps quiet contracts in coverage but excludes them from both formation stages',async()=>{
  const service=new FormationService(async()=>history.slice(0,78).map((b,i)=>({...b,turnover:i===75?'1000000':'100'})));
  service.start(id,78*minute);
  service.observe(trade(78,'107.8'));
  await service.tick(78*minute+4000);
  const list=service.list(78*minute+6000);
  expect(list.coverage.binance).toMatchObject({ready:1,illiquid:1});
  expect(list.items).toHaveLength(0);
  expect(list.trends).toHaveLength(0);
});
it('matches closed-minute replay when built only from trades in local mode',async()=>{
  const load=vi.fn(async()=>[]);
  const service=new FormationService(load,()=>true);
  service.start(id,0);
  const detector=newDetector(id,{...swing,minTurnoverDay:0,minTurnover15:0,minScore:0,maxPercent:3});
  const expected=history.flatMap((b,i)=>{
    for(const [j,price] of [b.open,b.low,b.high,b.close].entries())service.observe({...trade(i,price,j+1),quoteTurnover:'3750'});
    return advanceDetector(detector,b);
  }).find(e=>e.stage==='formed');
  expect(expected).toBeDefined();
  service.observe(trade(80,'109.4'));
  await service.drain();
  const list=service.list(80*minute+5);
  expect(list.localOnly).toBe(true);
  expect(list.items).toContainEqual(expect.objectContaining({id:expected!.id,contacts:expected!.contacts,score:expected!.score}));
  expect(load).not.toHaveBeenCalled();
});

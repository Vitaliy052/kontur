import {afterEach,expect,it,vi} from 'vitest';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {Engine} from '../../apps/server/src/market/engine.ts';
import {Store} from '../../apps/server/src/storage/store.ts';
import {replayTrace} from '../../tools/replay/session.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';
import {epoch,instrument,history,only,rules,scenario,recipients} from '../../tools/replay/scaling-fixtures.ts';
import type {Signal} from '../../packages/contracts/src/wire.ts';

const output='output/scaling-stage1';
const expected=JSON.parse(await readFile(new URL('../fixtures/scaling-baseline/expected.json',import.meta.url),'utf8'));
afterEach(()=>vi.restoreAllMocks());
const stable=(s:Signal)=>({ruleId:s.ruleId,marketAt:s.marketAt,episodeKey:s.episodeKey,evidence:s.evidence,
  settingsVersion:s.settingsVersion,previousAt:s.previousAt,count24h:s.count24h});

for(const rule of rules) it(`golden replay: ${rule}, exact boundary, two speeds and restart`,async()=>{
  const fixture=scenario(rule),runs:ReturnType<typeof stable>[][]=[],schemas:string[]=[];
  await mkdir(output,{recursive:true});
  const path=join(output,rule+'.ndjson');
  const rows=[{kind:'profile',at:epoch,settings:{version:1,effectiveAt:epoch,value:fixture.value}},
    {kind:'seed',at:epoch,id:instrument,observedAt:epoch,bars:history(),oi:[],scanning:true},
    ...fixture.events.map(event=>({kind:'input',at:event.receivedAt,event})),
    {kind:'tick',at:epoch+fixture.offset+3000},{kind:'finish',at:epoch+fixture.offset+3001,reason:'shutdown'}];
  await writeFile(path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  for(const speed of [100000,Infinity]) {
    // Market time stays fixed while the server clock changes by a day.
    const clock=epoch+(speed===Infinity?2:1)*86400000;
    vi.spyOn(Date,'now').mockReturnValue(clock);
    const {pool,schema}=await testDatabase(rule);schemas.push(schema);
    const store=new Store(pool),signals:Signal[]=[];
    const saved=await store.updateSettings(1,fixture.value,epoch);
    const engine=new Engine(store,saved!,{publishBar(){},publishStatus(){},publishSignal:s=>signals.push(s)});
    try {
      await engine.recover();await replayTrace(engine,path,speed);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({ruleId:rule,marketAt:epoch+fixture.offset,evidence:fixture.evidence});
      expect(signals[0].createdAt).toBe(clock);
      const persisted=await store.feed(0,100);
      expect(persisted).toEqual(signals);
      runs.push(signals.map(stable));
      expect(runs.at(-1)).toEqual(expected[rule]);
      await engine.drainWrites();engine.clearOutput();
      const restarted=new Engine(store,saved!,{publishBar(){},publishStatus(){},publishSignal:s=>signals.push(s)});
      try {
        await restarted.recover();await replayTrace(restarted,path,Infinity);
        expect(await store.feed(0,100)).toEqual(persisted);
        expect(signals).toHaveLength(1);
      } finally {await restarted.drainWrites();restarted.clearOutput();}
    } finally {await engine.drainWrites();engine.clearOutput();await pool.end();}
  }
  expect(runs[1]).toEqual(runs[0]);
  await writeFile(join(output,rule+'.json'),JSON.stringify({synthetic:true,schemas,runs},null,2)+'\n');
},30000);

it('two profile oracle: one ordered market, independent thresholds/cooldowns and activation boundary',async()=>{
  const contexts=await Promise.all(Object.entries(recipients.profiles).map(async([name,config])=>{
    const {pool,schema}=await testDatabase(name),store=new Store(pool),signals:Signal[]=[];
    const value=only('price_fast');Object.assign(value.price_fast,config);
    const settings=await store.updateSettings(1,value,epoch);
    const engine=new Engine(store,settings!,{publishBar(){},publishStatus(){},publishSignal:s=>signals.push(s)});
    engine.seed(instrument,history(),epoch);
    return {name,pool,schema,engine,signals};
  }));
  try {
    const actual:{offset:number;recipients:string[]}[]=[];
    for(const event of recipients.events) {
      const offset=event.eventAt-epoch,received:string[]=[];
      for(const context of contexts) {
        // Explicit harness boundary, not a claim that production presence exists.
        const active=recipients.lifecycle.filter(x=>x.profile===context.name&&x.offset<=offset).at(-1)?.action==='activate';
        if(!active) continue;
        const before=context.signals.length;
        await context.engine.observe(event);
        if(context.signals.length>before) received.push(context.name);
      }
      if(received.length) actual.push({offset,recipients:received});
    }
    expect(actual).toEqual(recipients.expected);
    await mkdir(output,{recursive:true});
    await writeFile(join(output,'recipients.json'),JSON.stringify({oracle:recipients,actual,
      profiles:contexts.map(c=>({name:c.name,schema:c.schema,signals:c.signals.map(stable)}))},null,2)+'\n');
  } finally {for(const c of contexts) {await c.engine.drainWrites();c.engine.clearOutput();await c.pool.end();}}
},30000);

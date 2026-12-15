import {expect,it} from 'vitest';
import {Store} from '../../apps/server/src/storage/store.ts';
import {testDatabase} from '../../tools/replay/test-database.ts';
import type {Instrument} from '../../packages/contracts/src/market.ts';

it('protects the persisted trading set after a restart and accepts normal delistings',async()=>{
  const {pool}=await testDatabase('catalogue');
  try{
    const rows:Instrument[]=Array.from({length:10},(_,i)=>({id:'binance:usdt-perp:T'+i+'USDT',exchange:'binance',
      symbol:'T'+i+'USDT',base:'T'+i,tickSize:'0.01',qtyStep:'1',price:'1',turnover24h:'10000',updatedAt:Date.now()}));
    await new Store(pool).saveInstruments('binance',rows);
    const store=new Store(pool);
    await expect(store.saveInstruments('binance',[])).rejects.toThrow('Неполный каталог');
    await expect(store.saveInstruments('binance',rows.slice(0,6))).rejects.toThrow('Неполный каталог');
    expect(await store.watchlist('binance')).toHaveLength(10);
    await store.saveInstruments('binance',rows.slice(0,9));
    expect(await store.watchlist('binance')).toHaveLength(9);
  }finally{await pool.end();}
});

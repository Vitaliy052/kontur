import {expect,it} from 'vitest';
import {workspaceSchema} from '../../packages/contracts/src/settings.ts';

const legacy={size:9,pins:[],exchanges:['bybit']};
it('keeps a legacy workspace unchanged until an independent grid venue is chosen',()=>{
  expect(workspaceSchema.parse(legacy)).toEqual(legacy);
  expect(workspaceSchema.parse({...legacy,marketExchanges:['binance']})).toEqual({...legacy,marketExchanges:['binance']});
});
it('requires one or two unique grid venues',()=>{
  for(const marketExchanges of [[],['bybit','bybit'],['binance','bybit','binance'],['unknown']])
    expect(workspaceSchema.safeParse({...legacy,marketExchanges}).success).toBe(false);
  expect(workspaceSchema.safeParse({...legacy,marketExchanges:['binance','bybit']}).success).toBe(true);
});

import {afterEach, describe, expect, it} from 'vitest';
import {createApp} from '../../apps/server/src/api/app.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';
import {barSchema} from '../../packages/contracts/src/market.ts';
import WebSocket from 'ws';

let app: ReturnType<typeof createApp> | undefined;
afterEach(async () => { await app?.close(); app=undefined; });

describe('private transport', () => {
  it('rejects unauthenticated bootstrap and WebSocket upgrades', async () => {
    app = createApp({origin:'http://127.0.0.1', ownerHash: await hashPassword('test-long-owner-pass'), secureCookie:false});
    expect((await app.inject('/api/bootstrap')).statusCode).toBe(401);
    const url = await app.listen({host:'127.0.0.1',port:0});
    const status = await new Promise<number>(resolve => {
      const client = new WebSocket(url.replace('http','ws')+'/ws', {origin:'http://127.0.0.1'});
      client.on('unexpected-response', (_request, response) => { response.resume(); resolve(response.statusCode!); });
      client.on('error', () => {});
    });
    expect(status).toBe(401);
  });
  it('rejects unaligned or nondecimal candles at the schema boundary', () => {
    const bar = {openAt:180000,open:'20',high:'20',low:'20',close:'20',turnover:'0',quality:'complete',final:true,revision:1};
    expect(barSchema.safeParse(bar).success).toBe(true);
    expect(barSchema.safeParse({...bar,openAt:180001}).success).toBe(false);
    expect(barSchema.safeParse({...bar,turnover:'NaN'}).success).toBe(false);
  });
});

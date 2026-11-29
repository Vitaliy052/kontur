import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {binanceCatalog,binanceTrade,binanceBars} from '../../apps/server/src/exchanges/binance/normalize.ts';
import {eligible} from '../../apps/server/src/market/universe.ts';
import {profile} from '../../packages/contracts/src/profile.ts';
import {clientMessage} from '../../packages/contracts/src/wire.ts';
import {symbolSchema} from '../../packages/contracts/src/market.ts';
import {normalizeSymbolQuery} from '../../packages/contracts/src/symbols.ts';

const sample=JSON.parse(readFileSync('tests/fixtures/binance/public-samples.json','utf8'));
it('selects only trading crypto USDⓈ-M USDT perpetual contracts',()=>{
  const btc=sample.rest.catalog.body.symbols[0];
  const contracts=[btc,{...btc,symbol:'USDCUSDC',quoteAsset:'USDC'},{...btc,symbol:'BTCUSDT260101',contractType:'CURRENT_QUARTER'},
    {...btc,symbol:'BTCUSD',marginAsset:'BTC'},{...btc,symbol:'STOCKUSDT',underlyingType:'EQUITY'}];
  expect(binanceCatalog(contracts,[],1).map(x=>x.id)).toEqual(['binance:usdt-perp:BTCUSDT']);
});
it('includes qualifying crypto tickers with Chinese characters in the catalogue and chart subscription',()=>{
  const symbols=['币安人生USDT','龙虾USDT','牛来USDT'];
  const basis=sample.rest.catalog.body.symbols[0];
  const instruments=binanceCatalog(symbols.map(symbol=>({...basis,symbol})),
    symbols.map(symbol=>({symbol,lastPrice:'0.45',quoteVolume:'4000000'})),1);
  expect(instruments.filter(row=>eligible(row,profile)).map(row=>row.symbol)).toEqual(symbols);
  const ids=instruments.map(row=>row.id);
  expect(clientMessage.safeParse({type:'chart.subscribe',ids,generation:1}).success).toBe(true);
  expect(normalizeSymbolQuery(' 龙虾usdt ')).toBe('龙虾USDT');
  expect(symbolSchema.safeParse('龙虾/USDT').success).toBe(false);
});
it('normalizes public aggregate trades without rounding IDs or counting COIN-M',()=>{
  const frame=sample.ws.frames.trade.raw as string;
  const received=sample.ws.frames.trade.receivedAt as number;
  const parsed=JSON.parse(frame).data;
  const result=binanceTrade(frame.replace('"a":'+parsed.a,'"a":9007199254740993'),received);
  expect(result).toMatchObject({tradeId:'9007199254740993',eventAt:parsed.T,quoteTurnover:'7462.8756'});
  expect(binanceTrade(frame.replace('"st":1','"st":2'),received)).toBeNull();
});
it('uses quote turnover and only REST bars closed before observation',()=>{
  const rows=sample.rest.candle.body;
  const bars=binanceBars(rows, rows[1][0]);
  expect(bars).toHaveLength(1);
  expect(bars[0].turnover).toBe(rows[0][7]);
});

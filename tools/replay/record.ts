import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const binance = process.env.BINANCE_REST ?? 'https://fapi.binance.com';
const bybit = process.env.BYBIT_REST ?? 'https://api.bybit.com';
const symbol = 'BTCUSDT';
const output = process.argv[2] ?? 'tests/fixtures';
const now = new Date().toISOString();

async function get(url: string) {
  const response = await fetch(url, {signal: AbortSignal.timeout(12000)});
  if (!response.ok) throw Error('HTTP ' + response.status);
  const body = await response.json();
  if (body.retCode !== undefined && body.retCode !== 0) throw Error('retCode ' + body.retCode);
  return body;
}

function capture(url: string, subscribe: object, key: (raw: string) => string | undefined) {
  return new Promise<{frames: Record<string, {receivedAt: number; raw: string}>; error?: string}>(resolve => {
    const frames: Record<string, {receivedAt: number; raw: string}> = {};
    const ws = new WebSocket(url);
    const finish = (error?: string) => {
      clearTimeout(timer);
      if (ws.readyState < WebSocket.CLOSING) ws.close();
      resolve({frames, error});
    };
    const timer = setTimeout(() => finish(frames.trade ? undefined : 'No trade before timeout'), 17000);
    ws.addEventListener('open', () => ws.send(JSON.stringify(subscribe)));
    ws.addEventListener('message', ({data}) => {
      if (typeof data !== 'string') return;
      const kind = key(data);
      if (kind && !frames[kind]) frames[kind] = {receivedAt: Date.now(), raw: data};
    });
    ws.addEventListener('error', e => finish('message' in e ? String(e.message) : 'WebSocket error'));
    ws.addEventListener('close', e => finish(e.code === 1000 ? undefined : 'WS close ' + e.code));
  });
}

const sources = [
  {
    id: 'binance',
    queries: {candle: binance+'/fapi/v1/klines?symbol='+symbol+'&interval=3m&limit=2',
      oi: binance+'/fapi/v1/openInterest?symbol='+symbol,
      catalog: binance+'/fapi/v1/exchangeInfo', clock: binance+'/fapi/v1/time'},
    stream: capture(process.env.BINANCE_WS ?? 'wss://fstream.binance.com/market/stream',
      {method:'SUBSCRIBE',params:['btcusdt@aggTrade','btcusdt@forceOrder','btcusdt@markPrice'],id:1}, raw => {
        const frame = JSON.parse(raw);
        return frame.id === 1 ? 'ack' : ({aggTrade:'trade',forceOrder:'liquidation',markPriceUpdate:'mark'} as Record<string,string>)[(frame.data ?? frame).e];
      }),
  },
  {
    id: 'bybit',
    queries: {candle: bybit+'/v5/market/kline?category=linear&symbol='+symbol+'&interval=3&limit=2',
      oi: bybit+'/v5/market/open-interest?category=linear&symbol='+symbol+'&intervalTime=5min&limit=2',
      catalog: bybit+'/v5/market/instruments-info?category=linear&symbol='+symbol, clock: bybit+'/v5/market/time'},
    stream: capture(process.env.BYBIT_WS ?? 'wss://stream.bybit.com/v5/public/linear',
      {op:'subscribe',args:['publicTrade.BTCUSDT','allLiquidation.BTCUSDT','tickers.BTCUSDT','kline.3.BTCUSDT']}, raw => {
        const frame = JSON.parse(raw);
        return frame.op === 'subscribe' ? 'ack' : ({publicTrade:'trade',allLiquidation:'liquidation',tickers:'ticker',kline:'kline'} as Record<string,string>)[frame.topic?.split('.')[0]];
      }),
  },
];
let failed = false;
await Promise.all(sources.map(async source => {
  const [rest, ws] = await Promise.all([
    Promise.all(Object.entries(source.queries).map(async ([kind, url]) => {
      try {
        const body = await get(url);
        if (kind === 'catalog' && source.id === 'binance') body.symbols = body.symbols.filter((item:{symbol:string}) => item.symbol === symbol);
        return [kind, {receivedAt: Date.now(), body}] as const;
      } catch (error) {
        failed = true;
        return [kind, {error: String(error)}] as const;
      }
    })),
    source.stream,
  ]);
  const dir = join(output, source.id);
  await mkdir(dir,{recursive:true});
  if (ws.error) failed = true;
  await writeFile(join(dir,'public-samples.json'), JSON.stringify({recordedAt:now,symbol,rest:Object.fromEntries(rest),ws}, null, 2)+'\n');
  console.log(source.id, rest.map(([k,v]) => k+('error' in v ? ' '+v.error : ' OK')).join(', '), 'WS', Object.keys(ws.frames).join(', ') || ws.error);
}));
if (failed) process.exitCode = 1;

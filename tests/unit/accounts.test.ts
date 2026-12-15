import type {Pool} from 'pg';
import {afterEach,expect,it,vi} from 'vitest';
import {createApp} from '../../apps/server/src/api/app.ts';
import {registerJournalRoutes} from '../../apps/server/src/journal/index.ts';
import {fetchHistory} from '../../apps/server/src/journal/history.ts';
import {groupTrades,type JournalEvent} from '../../apps/server/src/journal/trades.ts';
import type {JournalAccount,JournalCredentials} from '../../packages/contracts/src/journal.ts';

const keys:JournalCredentials={name:'Контур',exchange:'bybit',apiKey:'key-canary',secret:'secret-canary'};
const account:JournalAccount={id:'a',name:keys.name,exchange:keys.exchange,lastSyncAt:null,error:null};
const signal=new AbortController().signal;
const until=Date.now();
const response=(data:unknown)=>new Response(JSON.stringify(data));
const binance={enableReading:true,enableWithdrawals:false,enableInternalTransfer:false,enableMargin:false,
  enableFutures:false,permitsUniversalTransfer:false,enableVanillaOptions:false,enableFixApiTrade:false,
  enableSpotAndMarginTrading:false,enablePortfolioMarginTrading:false};
const bybit={retCode:0,result:{readOnly:1,permissions:{ContractTrade:['Order','Position'],Wallet:[]}}};

it('checks every permission before reading any history and fails closed on unknown scopes',async()=>{
  for(const [exchange,replies] of [
    ['binance',[{enableReading:true},{...binance,enableFutures:true},{...binance,enableWithdrawals:true},
      {...binance,enableNewTrade:true},{...binance,enableFixApiTrade:undefined}]],
    ['bybit',[{retCode:0,result:{...bybit.result,readOnly:0}},{retCode:0,result:{readOnly:1,permissions:{Wallet:['Withdraw']}}},
      {retCode:0,result:{readOnly:1,permissions:{New:['Danger']}}}]],
    ['okx',[{code:'0',data:[{perm:'read_only,trade'}]},{code:'0',data:[{perm:'withdraw'}]},{code:'0',data:[{}]}]],
  ] as const) {
    for(const reply of replies) {
      const request=vi.fn(async()=>response(reply));
      await expect(fetchHistory({...keys,exchange},null,until,signal,request)).rejects.toThrow('только для чтения');
      expect(request).toHaveBeenCalledTimes(1);
    }
  }
});

it('preserves long Binance trade ids and allocates income, partial fills and realized PnL',async()=>{
  const symbol='BTCUSDT';
  const fill={symbol,positionSide:'LONG',side:'BUY',qty:'1',price:'12',commission:'0.25',commissionAsset:'USDT',realizedPnl:'0'};
  const replies=[binance,[{symbol,incomeType:'FUNDING_FEE',time:4,tranId:1,income:'-0.7',asset:'USDT'}],
    [{...fill,id:1,time:1},{...fill,id:2,time:2,price:'8'},
      {...fill,id:3,time:3,side:'SELL',price:'13',realizedPnl:'3'},
      {...fill,id:4,time:5,side:'SELL',price:'19',realizedPnl:'9'}]];
  const request:typeof fetch=async(url,params)=>{
    expect(params).toMatchObject({method:'GET',redirect:'error',headers:{'X-MBX-APIKEY':keys.apiKey}});
    expect(String(url)).toMatch(/^https:\/\/(f?api)\.binance\.com\/.*signature=[0-9a-f]{64}$/);
    return new Response(JSON.stringify(replies.shift()).replace('"id":1','"id":9223372036854775807'));
  };
  const events=await fetchHistory({...keys,exchange:'binance'},until-1000,until,signal,request);
  expect(groupTrades(account,events)).toMatchObject({incomplete:false,trades:[{id:'a:BTCUSDT:9223372036854775807',
    entry:10,exit:16,fees:1,gross:12,funding:-0.7,pnl:10.3,qty:2,closedAt:5}]});
});

it('splits reversals, averages partial reentries and keeps simultaneous hedge positions independent',()=>{
  const fill={symbol:'SOLUSDT',price:'10',side:'buy' as const,qty:'1',fee:'0.1'};
  const events:JournalEvent[]=[
    {...fill,at:1,id:'a'},{...fill,at:2,id:'b',qty:'2',side:'sell',fee:'0.2',price:'12'},
    {...fill,at:3,id:'c',price:'11',closedSize:'0'},{...fill,at:4,id:'d',price:'9',closedSize:'1'},
    {...fill,at:5,id:'e',price:'12',qty:'0.5',side:'sell',closedSize:'0.5'},
    {...fill,at:6,id:'f',price:'12',closedSize:'0'},{...fill,at:7,id:'g',qty:'1.5',side:'sell',closedSize:'1.5'},
  ];
  expect(groupTrades(account,events)).toMatchObject({incomplete:false,trades:[
    {side:'long',gross:2,fees:0.2,closedAt:2},{side:'short',gross:3,fees:0.2,closedAt:4},
    {side:'long',gross:-2,fees:0.4,closedAt:7}]});
  expect(groupTrades(account,[events[3]])).toEqual({incomplete:true,trades:[]});
});

it('converts OKX contract sizes, signed fees and funding, keeping public requests unsigned',async()=>{
  const bill={instId:'BTC-USDT-SWAP',px:'100',sz:'2',fee:'-0.1',pnl:'0'};
  const replies=[[{perm:'read_only'}],[{...bill,ts:'1',billId:'1',subType:'3'},
    {...bill,ts:'2',billId:'2',subType:'174',pnl:'0.5'}],[{instId:bill.instId,ctVal:'0.01',ctValCcy:'BTC'}]];
  const events=await fetchHistory({...keys,exchange:'okx',passphrase:'pass-canary'},null,until,signal,async(url,init)=>{
    if(String(url).includes('/public/')) expect(init?.headers).toEqual({});
    else expect(init?.headers).toMatchObject({'OK-ACCESS-PASSPHRASE':'pass-canary'});
    return response({code:'0',data:replies.shift()});
  });
  expect(groupTrades(account,events).trades[0]).toMatchObject({qty:0.02,fees:0.1,funding:0.5,pnl:0.4,closedAt:null});
});

const origin='https://kontur.test',cookie='kontur_session='+'a'.repeat(64);
const headers={cookie,origin,'x-csrf-token':'csrf'};
const url='/api/journal/accounts';
let app:ReturnType<typeof createApp>;
afterEach(async()=>{await app?.close();vi.useRealTimers();});
function setup(request:typeof fetch,key?:string) {
  let stored:Record<string,unknown>|null=null;
  const query=vi.fn(async(sql:string,params:unknown[]=[])=>{
    if(sql.includes('INSERT INTO journal_accounts')) {
      const [events,id,name,exchange,fingerprint,credentials,synced_at]=params;
      stored={id,name,exchange,fingerprint,credentials,synced_at,events:JSON.parse(String(events)),error:null};
    }
    if(sql.includes('UPDATE journal_accounts SET error')&&stored) stored.error=params[1];
    if(sql.includes('DELETE FROM journal_accounts')) stored=null;
    if(sql.includes('jsonb_agg')&&stored) {
      const {id,name,exchange,synced_at,events,error}=stored;
      return {rows:[{id,name,exchange,lastSyncAt:synced_at,events,error}]};
    }
    return {rows:stored?[stored]:[]};
  });
  const logs:string[]=[];
  app=createApp({origin,secureCookie:true,ownerHash:'argon2id-v1$'+'0'.repeat(32)+'$'+'0'.repeat(64),
    sessions:{getSession:async()=>({expiresAt:until+3600_000,csrf:'csrf'}),saveSession:async()=>{},deleteSession:async()=>{}},
    logStream:{write:line=>logs.push(line)}});
  registerJournalRoutes(app,{query} as unknown as Pool,key,request);
  return {query,logs};
}

it('requires login, CSRF and a server encryption key before sending credentials',async()=>{
  const request=vi.fn(async()=>response(bybit));
  setup(request);
  expect((await app.inject('/api/journal')).statusCode).toBe(401);
  expect((await app.inject({url,method:'POST',headers:{cookie},payload:keys})).statusCode).toBe(403);
  expect((await app.inject({url,method:'POST',headers,payload:keys})).statusCode).toBe(503);
  expect(request).not.toHaveBeenCalled();
});

it('does not save or echo keys after malformed JSON, unknown permissions or transport errors',async()=>{
  const request=vi.fn(async()=>response({retCode:0,result:{readOnly:1}}));
  const {query,logs}=setup(request,Buffer.alloc(32,2).toString('base64'));
  const malformed=await app.inject({url,method:'POST',headers:{...headers,'content-type':'application/json'},
    payload:'{"apiKey":"key-canary",invalid}'});
  expect(malformed.statusCode).toBe(400);
  expect(request).not.toHaveBeenCalled();
  const denied=await app.inject({url,method:'POST',headers,payload:keys});
  expect(denied.statusCode).toBe(422);
  request.mockRejectedValueOnce(Error('secret-canary'));
  const failed=await app.inject({url,method:'POST',headers,payload:keys});
  expect(failed.statusCode).toBe(422);
  expect(query).not.toHaveBeenCalled();
  expect(JSON.stringify([malformed.body,denied.body,failed.body,logs])).not.toContain('canary');
});

it('stores ciphertext only, paginates history, rechecks permissions on manual and automatic sync, deletes',async()=>{
  vi.useFakeTimers({toFake:['setInterval','clearInterval']});
  let allowed=true,pages=0,checks=0;
  const request:typeof fetch=async(url,params)=>{
    expect(params?.headers).toMatchObject({'X-BAPI-API-KEY':keys.apiKey});
    if(String(url).includes('/query-api')) {
      checks++;
      return response(allowed?bybit:{retCode:0,result:{...bybit.result,readOnly:0}});
    }
    pages++;
    const fill={symbol:'BTCUSDT',execId:'1',execTime:'100',execType:'Trade',execFee:'1',execPrice:'10',execQty:'1',side:'Buy',closedSize:'0'};
    if(pages===2) expect(String(url)).toContain('cursor=next');
    return response({retCode:0,result:{nextPageCursor:pages===1?'next':'',list:pages===1?[fill]:[]}});
  };
  const {query,logs}=setup(request,Buffer.alloc(32,1).toString('base64'));
  const added=await app.inject({url,method:'POST',headers,payload:keys});
  expect(added.statusCode).toBe(200);
  expect(added.json().trades).toHaveLength(1);
  expect(pages).toBe(6);
  const id=added.json().accounts[0].id;
  allowed=false;
  await vi.advanceTimersByTimeAsync(300_000);
  expect(checks).toBe(2);
  const updated=await app.inject({url:url+'/'+id+'/sync',method:'POST',headers,payload:{}});
  expect(checks).toBe(3);
  expect(updated.json().accounts[0].error).toContain('только для чтения');
  expect(pages).toBe(6);
  expect((await app.inject({url:url+'/'+id,method:'DELETE',headers})).json()).toEqual({configured:true,accounts:[],trades:[]});
  expect(JSON.stringify([added.body,updated.body,query.mock.calls,logs])).not.toContain('canary');
});

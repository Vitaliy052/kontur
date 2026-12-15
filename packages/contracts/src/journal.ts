export type JournalExchange='binance'|'bybit'|'okx';
export type JournalCredentials={
  exchange:JournalExchange;name:string;apiKey:string;secret:string;passphrase?:string;
};
export type JournalAccount={
  id:string;name:string;exchange:JournalExchange;lastSyncAt:number|null;error:string|null;
};
export type JournalFill={
  id:string;at:number;side:'buy'|'sell';qty:number;price:number;fee:number;
};
// Milliseconds, USDT, fees as a cost, funding as a signed cash flow.
export type JournalTrade={
  id:string;accountId:string;exchange:JournalExchange;symbol:string;side:'long'|'short';
  openedAt:number;closedAt:number|null;entry:number;exit:number|null;qty:number;
  gross:number;fees:number;funding:number;pnl:number;fills:JournalFill[];
};
export type JournalSnapshot={configured:boolean;accounts:JournalAccount[];trades:JournalTrade[]};

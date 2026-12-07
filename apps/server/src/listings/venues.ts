// Calendar venues are independent from the two live-chart market adapters.
export const listingExchanges=['binance','bybit','gate','bingx','okx','bitget','mexc'] as const;
export type ListingExchange=typeof listingExchanges[number];
export const listingExchangeLabels:Record<ListingExchange,string>={binance:'Binance',bybit:'Bybit',gate:'Gate',bingx:'BingX',okx:'OKX',bitget:'Bitget',mexc:'MEXC'};

export function extraAnnouncementUrl(exchange:ListingExchange,url:URL):{id:string;url:string}|null {
  const rules={
    gate:{hosts:['www.gate.com','gate.com'],path:/^\/announcements\/article\/(\d{1,40})\/?$/},
    bingx:{hosts:['bingx.com','www.bingx.com'],path:/^\/en(?:-us)?\/support\/articles\/(\d{1,40})\/?$/i},
    okx:{hosts:['www.okx.com','okx.com'],path:/^\/help\/([a-z0-9-]{1,116})\/?$/},
    bitget:{hosts:['www.bitget.com','bitget.com'],path:/^\/(?:en\/)?support\/articles\/(\d{1,40})\/?$/},
    mexc:{hosts:['www.mexc.com','mexc.com'],path:/^\/(?:en-US\/)?announcements\/article\/(?:[a-z0-9-]+-)?(\d{1,40})\/?$/i},
  };
  if(exchange==='binance'||exchange==='bybit')return null;
  const rule=rules[exchange];if(!rule.hosts.includes(url.hostname))return null;
  const match=rule.path.exec(url.pathname);if(!match)return null;
  url.search='';url.hash='';return {id:exchange+':'+match[1],url:url.href};
}

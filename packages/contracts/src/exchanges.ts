// Only venues with a market adapter can supply live charts.
export const exchanges=['binance','bybit'] as const;
export type Exchange=typeof exchanges[number];
export const listingExchanges=[...exchanges,'gate','bingx','okx','bitget','mexc'] as const;
export type ListingExchange=typeof listingExchanges[number];
export const exchangeNames:Record<ListingExchange,string>={
  binance:'Binance',bybit:'Bybit',gate:'Gate',bingx:'BingX',okx:'OKX',bitget:'Bitget',mexc:'MEXC',
};

export function isExchange(id:string):id is Exchange {
  return exchanges.some(exchange=>exchange===id);
}
export function instrumentExchange(id:string) {
  const venue=id.split(':',1)[0];
  return isExchange(venue)?venue:undefined;
}
export function exchangeName(id:string) {
  const exchange=instrumentExchange(id);
  return exchange?exchangeNames[exchange]:'—';
}

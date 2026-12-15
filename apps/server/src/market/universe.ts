import {Decimal} from './decimal.ts';
import type {Instrument} from '../../../../packages/contracts/src/market.ts';
import type {Settings} from '../../../../packages/contracts/src/settings.ts';

export function checkCatalogue(size:number,previous:number) {
  if(!size || size<previous*0.7) throw Error(`Неполный каталог: ${size} инструментов, ранее ${previous}`);
}

export function eligible(instrument:Instrument,settings:Settings):boolean {
  const market=settings.marketFilters?.[instrument.exchange]??settings;
  return settings.exchanges.includes(instrument.exchange) && instrument.turnover24h!==null &&
    new Decimal(instrument.turnover24h).gte(market.turnover24h) &&
    (market.priceCap===null || market.exceptions.includes(instrument.symbol) ||
      (instrument.price!==null && new Decimal(instrument.price).lte(market.priceCap)));
}

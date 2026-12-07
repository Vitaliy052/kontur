ALTER TABLE listing_events DROP CONSTRAINT listing_events_exchange_check;
ALTER TABLE listing_events ADD CONSTRAINT listing_events_exchange_check
  CHECK (exchange IN ('binance','bybit','gate','bingx','okx','bitget','mexc'));
ALTER TABLE listing_announcements DROP CONSTRAINT listing_announcements_exchange_check;
ALTER TABLE listing_announcements ADD CONSTRAINT listing_announcements_exchange_check
  CHECK (exchange IN ('binance','bybit','gate','bingx','okx','bitget','mexc'));
ALTER TABLE listing_sync DROP CONSTRAINT listing_sync_exchange_check;
ALTER TABLE listing_sync ADD CONSTRAINT listing_sync_exchange_check
  CHECK (exchange IN ('binance','bybit','gate','bingx','okx','bitget','mexc'));

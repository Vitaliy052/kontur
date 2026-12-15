-- Stop the app first. Any row incompatible with 010 aborts the entire rollback.
BEGIN;
SELECT pg_advisory_xact_lock(38482056);
ALTER TABLE listing_events DROP CONSTRAINT listing_events_exchange_fkey,
  ADD CHECK (exchange IN ('binance','bybit','gate','bingx','okx','bitget','mexc'));
ALTER TABLE listing_announcements DROP CONSTRAINT listing_announcements_exchange_fkey,
  ADD CHECK (exchange IN ('binance','bybit','gate','bingx','okx','bitget','mexc'));
ALTER TABLE listing_sync DROP CONSTRAINT listing_sync_exchange_fkey,
  ADD CHECK (exchange IN ('binance','bybit','gate','bingx','okx','bitget','mexc'));
DROP TABLE listing_venues;
DROP INDEX bars_open_at, oi_samples_at, liquidation_buckets_at,
  coverage_gaps_end_at, price_alert_events_completed_at;
DELETE FROM schema_migrations WHERE name='011_storage.sql';
COMMIT;

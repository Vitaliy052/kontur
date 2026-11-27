ALTER TABLE listing_sync DROP CONSTRAINT listing_sync_exchange_check;
ALTER TABLE listing_sync ADD CHECK (exchange IN ('binance','bybit'));

ALTER TABLE listing_announcements ADD COLUMN exchange text NOT NULL DEFAULT 'bybit'
  CHECK (exchange IN ('binance','bybit'));

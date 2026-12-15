CREATE INDEX bars_open_at ON bars(open_at);
CREATE INDEX oi_samples_at ON oi_samples(at);
CREATE INDEX liquidation_buckets_at ON liquidation_buckets(at);
CREATE INDEX coverage_gaps_end_at ON coverage_gaps(end_at);
CREATE INDEX price_alert_events_completed_at ON price_alert_events(created_at)
  WHERE telegram_status <> 'pending';

-- Preserve historical venues even if the current release no longer polls them.
CREATE TABLE listing_venues (exchange text PRIMARY KEY);
INSERT INTO listing_venues(exchange)
  SELECT exchange FROM listing_events
  UNION SELECT exchange FROM listing_announcements
  UNION SELECT exchange FROM listing_sync;

ALTER TABLE listing_events DROP CONSTRAINT listing_events_exchange_check,
  ADD FOREIGN KEY (exchange) REFERENCES listing_venues(exchange);
ALTER TABLE listing_announcements DROP CONSTRAINT listing_announcements_exchange_check,
  ADD FOREIGN KEY (exchange) REFERENCES listing_venues(exchange);
ALTER TABLE listing_sync DROP CONSTRAINT listing_sync_exchange_check,
  ADD FOREIGN KEY (exchange) REFERENCES listing_venues(exchange);

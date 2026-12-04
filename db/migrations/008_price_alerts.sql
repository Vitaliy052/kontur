CREATE TABLE price_alerts (
 id uuid PRIMARY KEY,
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 instrument_id text NOT NULL,
 price text NOT NULL CHECK(price ~ '^\d{1,32}(\.\d{1,24})?$' AND price::numeric>0),
 enabled boolean NOT NULL DEFAULT true,
 telegram boolean NOT NULL DEFAULT false,
 created_at bigint NOT NULL,
 triggered_at bigint
);
CREATE INDEX price_alerts_active_instrument ON price_alerts(instrument_id) WHERE enabled;
CREATE TABLE price_alert_events (
 seq bigserial PRIMARY KEY,
 id uuid NOT NULL UNIQUE,
 alert_id uuid NOT NULL,
 instrument_id text NOT NULL,
 level text NOT NULL,
 price text NOT NULL,
 direction text NOT NULL CHECK(direction IN ('up','down')),
 market_at bigint NOT NULL,
 created_at bigint NOT NULL,
 telegram_chat_id text,
 telegram_status text NOT NULL CHECK(telegram_status IN ('pending','sent','failed','skipped')),
 telegram_attempts integer NOT NULL DEFAULT 0,
 telegram_next_at bigint NOT NULL DEFAULT 0,
 telegram_error text,
 telegram_sent_at bigint
);
CREATE INDEX price_alert_events_delivery ON price_alert_events(telegram_next_at,seq) WHERE telegram_status='pending';

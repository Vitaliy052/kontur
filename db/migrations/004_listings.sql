CREATE TABLE listing_announcements (
  id text PRIMARY KEY,
  url text NOT NULL,
  title text NOT NULL,
  publish_time bigint,
  review text,
  reviewed_at bigint
);

CREATE TABLE listing_events (
  id uuid PRIMARY KEY,
  exchange text NOT NULL CHECK (exchange IN ('binance', 'bybit')),
  market text NOT NULL CHECK (market IN ('spot', 'perpetual')),
  symbol text NOT NULL,
  value jsonb NOT NULL
);
CREATE INDEX listing_events_instrument ON listing_events (exchange,market,symbol);

CREATE TABLE listing_event_announcements (
  event_id uuid NOT NULL REFERENCES listing_events(id),
  announcement_id text NOT NULL REFERENCES listing_announcements(id),
  PRIMARY KEY (event_id,announcement_id)
);
CREATE INDEX listing_event_announcements_article ON listing_event_announcements (announcement_id);

CREATE TABLE listing_history (
  event_id uuid NOT NULL REFERENCES listing_events(id),
  version integer NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (event_id,version)
);

CREATE TABLE listing_sync (
  exchange text PRIMARY KEY CHECK (exchange='bybit'),
  attempted_at bigint NOT NULL,
  success_at bigint,
  state text NOT NULL CHECK (state IN ('available','partial','unavailable'))
);

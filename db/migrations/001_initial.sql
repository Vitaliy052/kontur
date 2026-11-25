CREATE TABLE settings_versions (
  version integer PRIMARY KEY,
  effective_at bigint NOT NULL,
  value jsonb NOT NULL
);
CREATE TABLE workspace (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  version integer NOT NULL,
  value jsonb NOT NULL
);
INSERT INTO workspace(version,value) VALUES (1,'{"size":9,"pins":[],"exchanges":["binance","bybit"]}');
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  expires_at bigint NOT NULL,
  csrf text NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE instruments (
  id text PRIMARY KEY,
  value jsonb NOT NULL,
  status text NOT NULL DEFAULT 'trading',
  first_seen bigint NOT NULL,
  last_seen bigint NOT NULL
);
CREATE TABLE bars (
  instrument_id text NOT NULL,
  open_at bigint NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY(instrument_id,open_at)
);
CREATE TABLE feed_counter (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  seq bigint NOT NULL
);
INSERT INTO feed_counter(seq) VALUES(0);
CREATE TABLE detector_state (
  instrument_id text NOT NULL,
  rule_id text NOT NULL,
  last_at bigint,
  last_episode text,
  PRIMARY KEY(instrument_id,rule_id)
);
CREATE TABLE signals (
  id uuid PRIMARY KEY,
  seq bigint UNIQUE NOT NULL,
  instrument_id text NOT NULL,
  rule_id text NOT NULL,
  episode_key text NOT NULL,
  market_at bigint NOT NULL,
  settings_version integer NOT NULL REFERENCES settings_versions(version),
  value jsonb NOT NULL,
  context jsonb NOT NULL,
  UNIQUE(instrument_id,rule_id,episode_key)
);
CREATE INDEX signals_instrument_at ON signals(instrument_id,rule_id,market_at DESC);
CREATE INDEX signals_recent ON signals(market_at DESC);
CREATE TABLE coverage_gaps (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exchange text NOT NULL,
  start_at bigint NOT NULL,
  end_at bigint NOT NULL,
  reason text NOT NULL
);

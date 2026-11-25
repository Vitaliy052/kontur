CREATE TABLE oi_samples (
  instrument_id text NOT NULL,
  at bigint NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY(instrument_id,at)
);
CREATE TABLE liquidation_buckets (
  instrument_id text NOT NULL,
  at bigint NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY(instrument_id,at)
);
CREATE TABLE pump_episodes (
  id uuid PRIMARY KEY REFERENCES signals(id),
  instrument_id text NOT NULL,
  opened_at bigint NOT NULL,
  closed_at bigint,
  value jsonb NOT NULL
);
CREATE UNIQUE INDEX pump_one_open ON pump_episodes(instrument_id) WHERE closed_at IS NULL;
CREATE INDEX pump_recent ON pump_episodes(instrument_id,opened_at DESC);
ALTER TABLE signals ADD COLUMN panel_context jsonb NOT NULL DEFAULT '{"oi":[],"liq":[]}';

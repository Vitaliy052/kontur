BEGIN;
SELECT pg_advisory_xact_lock(38482056);
-- Local chart archive. Separate from scanner state and historical signal evidence.
CREATE TABLE IF NOT EXISTS chart_candles (
  instrument_id text NOT NULL,
  frame text NOT NULL CHECK (frame IN ('1m','3m','5m','15m','1h','4h','1d')),
  open_at bigint NOT NULL,
  observed_at bigint NOT NULL,
  value jsonb NOT NULL CHECK (value @> '{"final":true,"quality":"complete"}'::jsonb AND
    value ? 'openAt' AND (value->>'openAt')::bigint=open_at),
  PRIMARY KEY(instrument_id,frame,open_at)
);
DELETE FROM schema_migrations WHERE name='015_retire_empty_chart_candles.sql';
COMMIT;

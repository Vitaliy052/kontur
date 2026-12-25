-- One derived value per instrument, independent of candle retention.
CREATE TABLE watchlist_natr (
  instrument_id text PRIMARY KEY,
  closed_at bigint NOT NULL CHECK (closed_at > 0 AND closed_at % 300000 = 0),
  value double precision NOT NULL CHECK (value >= 0 AND value < 'Infinity'::double precision)
);

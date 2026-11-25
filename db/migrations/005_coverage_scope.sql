ALTER TABLE coverage_gaps ADD COLUMN instrument_id text;
CREATE INDEX coverage_gaps_instrument_at ON coverage_gaps(instrument_id,start_at DESC);

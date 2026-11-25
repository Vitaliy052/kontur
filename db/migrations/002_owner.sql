CREATE TABLE drawings (
  id uuid PRIMARY KEY,
  instrument_id text NOT NULL,
  version integer NOT NULL,
  value jsonb NOT NULL
);
CREATE INDEX drawings_instrument ON drawings(instrument_id);
ALTER TABLE detector_state ADD COLUMN active boolean NOT NULL DEFAULT false;

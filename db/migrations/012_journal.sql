CREATE TABLE journal_accounts (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  exchange text NOT NULL CHECK (exchange IN ('binance','bybit','okx')),
  fingerprint text NOT NULL UNIQUE,
  credentials text NOT NULL,
  synced_at bigint NOT NULL,
  error text
);
CREATE TABLE journal_events (
  account_id uuid NOT NULL REFERENCES journal_accounts ON DELETE CASCADE,
  event_id text NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (account_id,event_id)
);

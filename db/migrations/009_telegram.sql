CREATE TABLE telegram_integration (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  token_fingerprint text,
  generation bigint NOT NULL DEFAULT 0,
  bot_username text,
  chat_id text,
  chat_label text,
  pair_hash text,
  pair_expires_at bigint,
  update_offset bigint NOT NULL DEFAULT 0,
  error text
);
INSERT INTO telegram_integration(singleton) VALUES(true);
ALTER TABLE price_alert_events ADD COLUMN telegram_generation bigint NOT NULL DEFAULT 0;

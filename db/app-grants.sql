-- Applied by the Compose migrator after the schema is ready, including after a no-ACL restore.
DO $$
BEGIN
  EXECUTE format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM PUBLIC',current_database());
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO kontur_app;
GRANT SELECT, UPDATE ON feed_counter, workspace TO kontur_app;
GRANT SELECT, INSERT ON settings_versions, listing_event_announcements, listing_history TO kontur_app;
GRANT SELECT, INSERT, DELETE ON sessions, signals, coverage_gaps TO kontur_app;
GRANT SELECT, INSERT, UPDATE ON watchlist_natr TO kontur_app;
GRANT SELECT, INSERT, UPDATE ON listing_announcements, listing_events, listing_sync,
  telegram_integration TO kontur_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON instruments, detector_state, bars, oi_samples,
  liquidation_buckets, pump_episodes, drawings, price_alerts, price_alert_events TO kontur_app;
GRANT USAGE ON SEQUENCE price_alert_events_seq_seq TO kontur_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON journal_accounts TO kontur_app;
GRANT SELECT, INSERT ON journal_events TO kontur_app;

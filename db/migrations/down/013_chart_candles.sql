-- Derived local data only. The scanner, settings and journal remain untouched.
BEGIN;
SELECT pg_advisory_xact_lock(38482056);
DROP TABLE chart_candles;
DELETE FROM schema_migrations WHERE name='013_chart_candles.sql';
COMMIT;

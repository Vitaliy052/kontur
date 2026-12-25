BEGIN;
SELECT pg_advisory_xact_lock(38482056);
DROP TABLE watchlist_natr;
DELETE FROM schema_migrations WHERE name='014_watchlist_natr.sql';
COMMIT;

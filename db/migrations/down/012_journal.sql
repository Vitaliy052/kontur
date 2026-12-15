-- Refuse rollback while any account still holds credentials or trade history.
BEGIN;
SELECT pg_advisory_xact_lock(38482056);
LOCK TABLE journal_accounts IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM journal_accounts) THEN
    RAISE EXCEPTION 'Export the journal and disconnect all accounts first';
  END IF;
END $$;
DROP TABLE journal_events, journal_accounts;
DELETE FROM schema_migrations WHERE name='012_journal.sql';
COMMIT;

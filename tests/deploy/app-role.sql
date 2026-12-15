-- Run with psql as kontur_app after the Compose migration on a disposable database.
\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF current_user <> 'kontur_app'
    OR pg_has_role(current_user,'kontur','MEMBER')
    OR has_database_privilege(current_database(),'CREATE,TEMPORARY')
    OR has_schema_privilege('public','CREATE')
    OR has_table_privilege('schema_migrations','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('settings_versions','UPDATE,DELETE')
    OR has_table_privilege('bars','TRUNCATE')
  THEN RAISE EXCEPTION 'Unexpected application privileges';
  END IF;
  BEGIN
    CREATE TABLE public.app_ddl_probe (id integer);
    RAISE EXCEPTION 'DDL succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
INSERT INTO coverage_gaps(exchange,start_at,end_at,reason) VALUES ('bybit',1,2,'test');
INSERT INTO price_alert_events(id,alert_id,instrument_id,level,price,direction,market_at,created_at,telegram_status)
  VALUES (gen_random_uuid(),gen_random_uuid(),'test','1','2','up',1,1,'skipped') RETURNING seq;
UPDATE feed_counter SET seq=seq+1 RETURNING seq;
SELECT version FROM settings_versions ORDER BY version DESC LIMIT 1;
DELETE FROM bars WHERE false;
ROLLBACK;

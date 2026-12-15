\set ON_ERROR_STOP on
\getenv owner_password KONTUR_DB_PASSWORD
\getenv app_password KONTUR_APP_PASSWORD
BEGIN;
-- Existing volumes already have the owner and its tables. Keep ownership intact.
SELECT NOT EXISTS (SELECT FROM pg_roles WHERE rolname='kontur') AS create_owner \gset
\if :create_owner
  CREATE ROLE kontur LOGIN PASSWORD :'owner_password';
  SELECT format('ALTER DATABASE %I OWNER TO kontur', current_database()) \gexec
\endif
SELECT NOT EXISTS (SELECT FROM pg_roles WHERE rolname='kontur_app') AS create_app \gset
\if :create_app
  CREATE ROLE kontur_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD :'app_password';
\endif
COMMIT;

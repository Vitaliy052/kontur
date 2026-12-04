\getenv app_password KONTUR_DB_PASSWORD
CREATE ROLE kontur LOGIN PASSWORD :'app_password';
SELECT format('ALTER DATABASE %I OWNER TO kontur', current_database()) \gexec

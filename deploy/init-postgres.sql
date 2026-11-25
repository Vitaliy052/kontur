\getenv app_password KONTUR_DB_PASSWORD
CREATE ROLE kontur LOGIN PASSWORD :'app_password';
ALTER DATABASE kontur OWNER TO kontur;

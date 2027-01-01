-- What the API and the worker may do: read and write rows, nothing else. Run it as the owner of the tables, after the
-- first migration. New tables are covered by the last statements. Then give the programs a user of their own:
--   CREATE USER kramik_programs PASSWORD '…' IN ROLE kramik_app;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kramik_app') THEN CREATE ROLE kramik_app NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO kramik_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO kramik_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO kramik_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO kramik_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO kramik_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO kramik_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO kramik_app;
-- History is written once. Triggers refuse changes as well; this is the second lock.
REVOKE UPDATE, DELETE ON audit_events FROM kramik_app;
REVOKE ALL ON _prisma_migrations FROM kramik_app;

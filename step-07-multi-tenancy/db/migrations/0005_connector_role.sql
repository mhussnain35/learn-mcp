-- 0005: the connector role, the only role the Worker connects as.
--
-- Two roles, least privilege:
--   - the owner role (neondb_owner on Neon) owns the tables and runs these
--     migrations and the seed script. The Worker never uses it.
--   - stockroom_app, made here, reads and writes business rows and nothing
--     else: it can't change the schema, truncate a table or skip row-level
--     security.
--
-- Made in SQL on purpose. A role made in the Neon console or API joins
-- neon_superuser and gets BYPASSRLS, which skips every policy in 0006.
--
-- No password here: this file is committed. Set one by hand on each branch
-- (see NOTES.md), and give it to Hyperdrive, never to the repo.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    -- Spelled out even though they are the defaults, so the role's limits
    -- are readable here. test/rls.test.ts checks them on the live role.
    -- (Not an ALTER ROLE: changing BYPASSRLS or REPLICATION, even to turn
    -- it off, needs a role that has it, and the owner shouldn't.)
    CREATE ROLE stockroom_app
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

-- Nobody but the owner may create objects in public (the default from
-- Postgres 15, made explicit for older servers).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app;

-- Row access only. No TRUNCATE, REFERENCES or TRIGGER.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items
  TO stockroom_app;

-- compare_designs reads the original spreadsheet. It is the demo import,
-- the same for every company and with no org_id, so it is read-only
-- reference data rather than a business table. The other staging tables
-- were only steps on the way to 3NF, so the connector gets nothing there.
GRANT USAGE ON SCHEMA staging TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;

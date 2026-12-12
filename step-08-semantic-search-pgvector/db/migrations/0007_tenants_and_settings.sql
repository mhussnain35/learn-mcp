-- 0007: which tier each company is on, and each company's own settings.
--
-- tenants is the control plane (see TENANCY.md). It lives in the shared
-- database, and the tenant router reads it to choose the company's database:
-- no row, or tier 'shared', means the shared tables behind the HYPERDRIVE
-- binding; tier 'dedicated' names the Hyperdrive binding in front of the
-- company's own Neon database. Only the owner role changes it
-- (npm run tenant:set-tier); the connector may read the caller's own row.
--
-- company_settings holds per-company rules (book lesson 19.11): one row per
-- company, in that company's own database, so a dedicated company's settings
-- never sit in the shared tables.
--
-- The same numbered migrations run on every tenant database, so both tables
-- exist everywhere; tenants just stays empty in a dedicated database.

CREATE TABLE tenants (
  org_id      text PRIMARY KEY,
  tier        text NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared', 'dedicated')),
  -- A Worker binding name, never a connection string: the Worker holds none.
  binding     text CHECK (binding ~ '^HYPERDRIVE_[A-Z0-9_]+$'),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((tier = 'shared') = (binding IS NULL))
);

CREATE TABLE company_settings (
  org_id                   text PRIMARY KEY,
  currency                 text NOT NULL DEFAULT 'PKR'
                           CHECK (currency IN ('PKR', 'USD', 'AED', 'SAR', 'GBP', 'EUR')),
  -- Pakistan's fiscal year starts in July.
  fiscal_year_start_month  integer NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  -- Orders at or above this total (before tax) count as large orders.
  sales_threshold          numeric(14,2) NOT NULL DEFAULT 100000 CHECK (sales_threshold >= 0),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  updated_by               text
);

ALTER TABLE tenants          ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants          FORCE ROW LEVEL SECURITY;
ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON tenants
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector reads its own tier but never changes it, and reads and
-- writes its own settings. Nobody may TRUNCATE either table.
GRANT SELECT ON tenants TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
REVOKE TRUNCATE ON tenants, company_settings FROM PUBLIC;
REVOKE TRUNCATE ON tenants, company_settings FROM CURRENT_USER;

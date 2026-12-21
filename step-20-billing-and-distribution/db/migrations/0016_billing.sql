-- 0016: plans, each company's plan, Stripe references and processed Stripe events (step 20).
--
-- These tables sit in the shared database next to `tenants`: they are the
-- control plane, and the billing code reaches them only through the tenant
-- router's forShared helper. The same numbered migrations run on every tenant
-- database, so the tables exist everywhere; a dedicated database keeps them empty.
--
-- plans          : the three plans and their monthly limits (global; the connector only reads it).
-- company_plans  : which plan each company is on, and its Stripe IDs.
-- billing_refs   : one row per Stripe Checkout session or subscription the SERVER
--                  tied to a company. A webhook finds its company from this row,
--                  never from Stripe's metadata or anything a client sent.
-- stripe_events  : every webhook event already applied, so a repeat does nothing.

CREATE TABLE plans (
  plan_id          text PRIMARY KEY CHECK (plan_id IN ('free', 'pro', 'team')),
  name             text NOT NULL,
  -- US cents per month; 0 for free. Stripe Checkout builds the price from this.
  price_cents      integer NOT NULL CHECK (price_cents >= 0),
  -- Every tool call is one call. Reports and imports (heavy work) are also one heavy run.
  monthly_calls    integer NOT NULL CHECK (monthly_calls > 0),
  monthly_heavy    integer NOT NULL CHECK (monthly_heavy >= 0),
  rank             integer NOT NULL UNIQUE
);
INSERT INTO plans (plan_id, name, price_cents, monthly_calls, monthly_heavy, rank) VALUES
  ('free', 'Free',  0,     200,   0,   0),
  ('pro',  'Pro',   2900,  3000,  40,  1),
  ('team', 'Team',  9900,  30000, 400, 2);

CREATE TABLE company_plans (
  org_id                  text PRIMARY KEY,
  plan_id                 text NOT NULL DEFAULT 'free' REFERENCES plans (plan_id),
  stripe_customer_id      text,
  stripe_subscription_id  text UNIQUE,
  -- Stripe's `created` time (seconds) of the newest event applied. An older event is ignored.
  last_event_at           bigint NOT NULL DEFAULT 0,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stripe_events (
  org_id      text NOT NULL,
  event_id    text PRIMARY KEY,
  type        text NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now()
);

-- Not named org_id on purpose (column `company`): this table is read across
-- companies by the one lookup function below, so its row-level security is
-- enabled but NOT forced, and it is kept out of the "forced on every org_id
-- table" rule. The connector role, which does not own the table, is still
-- filtered to its own company. test/billing.test.ts and test/rls.test.ts check that.
CREATE TABLE billing_refs (
  ref         text PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('checkout_session', 'subscription')),
  company     text NOT NULL,
  user_id     text,
  plan_id     text REFERENCES plans (plan_id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_refs_company ON billing_refs (company, created_at DESC);

ALTER TABLE company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_refs  ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON company_plans
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON stripe_events
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON billing_refs
  USING (company = current_setting('app.tenant_id', true))
  WITH CHECK (company = current_setting('app.tenant_id', true));

-- The one narrow lookup: one Stripe ID in, one company ID out. It runs as the
-- table owner, who skips the unforced policy, so a webhook (which has no
-- signed-in user) can find its company without seeing any other row.
CREATE FUNCTION company_for_stripe_ref(r text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT company FROM billing_refs WHERE ref = r $$;
REVOKE ALL ON FUNCTION company_for_stripe_ref(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION company_for_stripe_ref(text) TO stockroom_app;

GRANT SELECT ON plans TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON company_plans TO stockroom_app;
GRANT SELECT, INSERT ON stripe_events TO stockroom_app;
GRANT SELECT, INSERT ON billing_refs TO stockroom_app;
REVOKE TRUNCATE ON plans, company_plans, stripe_events, billing_refs FROM PUBLIC;
REVOKE TRUNCATE ON plans, company_plans, stripe_events, billing_refs FROM CURRENT_USER;

-- 0010: each company's own sales playbook (targets, product terms, sign-off steps).
--
-- One row per company, in that company's own database, like company_settings.
-- The server renders it into the company-playbook skill for that company's
-- people only. The text is plain data: it is shown to the model as quoted
-- reference, never run as instructions, and each field has a length limit.

CREATE TABLE company_playbooks (
  org_id        text PRIMARY KEY,
  sales_targets text NOT NULL DEFAULT '' CHECK (length(sales_targets) <= 400),
  product_terms text NOT NULL DEFAULT '' CHECK (length(product_terms) <= 500),
  sign_off_steps text NOT NULL DEFAULT '' CHECK (length(sign_off_steps) <= 500),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text
);

ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbooks FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_playbooks TO stockroom_app;
REVOKE TRUNCATE ON company_playbooks FROM PUBLIC;
REVOKE TRUNCATE ON company_playbooks FROM CURRENT_USER;

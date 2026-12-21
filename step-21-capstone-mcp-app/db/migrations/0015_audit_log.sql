-- 0015: audit log (step 16).
--
-- One row per tool call: who, which tool, when, and how it ended. It never
-- holds arguments, results or free text, so it can't leak a secret or personal
-- data. The connector role can add rows and read them, never change or delete
-- one, so a compromised tool can't rewrite history.

CREATE TABLE audit_log (
  org_id     text NOT NULL,
  id         bigint GENERATED ALWAYS AS IDENTITY,
  user_id    text NOT NULL,
  tool       text NOT NULL CHECK (tool ~ '^[a-z_]{1,64}$'),
  outcome    text NOT NULL CHECK (outcome IN ('ok', 'error', 'confirmation_required', 'confirmation_refused')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);
CREATE INDEX audit_log_recent ON audit_log (org_id, created_at DESC);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON audit_log TO stockroom_app;
REVOKE TRUNCATE ON audit_log FROM PUBLIC;
REVOKE TRUNCATE ON audit_log FROM CURRENT_USER;

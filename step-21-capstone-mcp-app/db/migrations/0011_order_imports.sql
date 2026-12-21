-- 0011: bulk order imports (step 12).
--
-- `imports` has one row per import a user starts: who started it, how many CSV
-- rows it holds, and a refusal reason if it was stopped. `import_rows` has one
-- row per CSV row that has been handled, done or failed, keyed by the import
-- and the row number. That key is what makes the queue consumer idempotent:
-- a message delivered twice finds its rows already there and writes nothing.
-- Progress is counted from import_rows, so there is no counter to race on.

CREATE TABLE imports (
  org_id         text NOT NULL,
  import_id      text NOT NULL,
  user_id        text NOT NULL,
  total_rows     int  NOT NULL CHECK (total_rows BETWEEN 1 AND 1000),
  refusal_reason text CHECK (length(refusal_reason) <= 300),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE import_rows (
  org_id       text NOT NULL,
  import_id    text NOT NULL,
  row_number   int  NOT NULL CHECK (row_number >= 1),
  status       text NOT NULL CHECK (status IN ('done', 'failed')),
  order_id     text,
  error_reason text CHECK (length(error_reason) <= 300),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id),
  CHECK ((status = 'done' AND order_id IS NOT NULL) OR (status = 'failed' AND error_reason IS NOT NULL))
);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_rows
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON imports TO stockroom_app;
GRANT SELECT, INSERT ON import_rows TO stockroom_app;
REVOKE TRUNCATE ON imports, import_rows FROM PUBLIC;
REVOKE TRUNCATE ON imports, import_rows FROM CURRENT_USER;

-- 0012: year-end sales reports run as Cloudflare Workflows (step 13).
--
-- `report_runs` has one row per report a user starts: who started it, which
-- year, where the Workflow is now, and why it was stopped if it was. The run
-- ID is also the Workflow instance ID. `sales_reports` holds the finished
-- report (as JSON) and, once a manager approves it and the publish step
-- passes its checks, the time it was published. Both Workflow steps that
-- write here are safe to run twice: they are upserts keyed by (org_id, run_id).

CREATE TABLE report_runs (
  org_id         text NOT NULL,
  run_id         text NOT NULL,
  user_id        text NOT NULL,
  report_year    int  NOT NULL CHECK (report_year BETWEEN 2000 AND 2100),
  status         text NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'running', 'awaiting_approval', 'published', 'refused', 'expired')),
  current_step   text CHECK (length(current_step) <= 80),
  refusal_reason text CHECK (length(refusal_reason) <= 300),
  approved_by    text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, run_id)
);

CREATE TABLE sales_reports (
  org_id       text NOT NULL,
  run_id       text NOT NULL,
  report       jsonb NOT NULL,
  published_at timestamptz,
  PRIMARY KEY (org_id, run_id),
  FOREIGN KEY (org_id, run_id) REFERENCES report_runs (org_id, run_id)
);

ALTER TABLE report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_runs
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON report_runs TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON sales_reports TO stockroom_app;
REVOKE TRUNCATE ON report_runs, sales_reports FROM PUBLIC;
REVOKE TRUNCATE ON report_runs, sales_reports FROM CURRENT_USER;

-- 0013: progress, a confirmation step and cancellation for report tasks (step 14).
--
-- A report run can now report how far along it is, ask the user to confirm a
-- large report (status input_required, with the question kept in input_request),
-- and be cancelled. report_years is how many calendar years the report covers,
-- ending at report_year; more than one year needs the user's confirmation.

ALTER TABLE report_runs
  ADD COLUMN report_years     int  NOT NULL DEFAULT 1 CHECK (report_years BETWEEN 1 AND 3),
  ADD COLUMN progress_percent int  NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
  ADD COLUMN progress_message text CHECK (length(progress_message) <= 200),
  ADD COLUMN input_request    jsonb;

ALTER TABLE report_runs DROP CONSTRAINT report_runs_status_check;
ALTER TABLE report_runs ADD CONSTRAINT report_runs_status_check
  CHECK (status IN ('queued', 'running', 'input_required', 'awaiting_approval', 'published', 'refused', 'expired', 'cancelled'));

-- 0014: business events (step 15).
--
-- `event_outbox` is the transactional outbox: an event is written in the same
-- transaction as the change that caused it (a new order), so a rolled-back
-- order never leaves an event behind and a crash after the commit never loses
-- one. The event ID is built from the thing that happened, so saving the same
-- order twice makes the same event once. A queue publishes from here, and
-- `published_at` says it was handed to the queue consumer.
--
-- `event_subscriptions` holds who wants what: one row per user per company,
-- the event types they chose, and how they hear (poll = list_recent_events,
-- webhook = a signed POST). `monthly_threshold_alerts` remembers the months
-- whose sales.threshold_reached event was already sent.

CREATE TABLE event_outbox (
  org_id       text NOT NULL,
  event_id     text NOT NULL CHECK (length(event_id) <= 100),
  type         text NOT NULL CHECK (type IN ('order.created', 'sales.threshold_reached')),
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, event_id)
);
CREATE INDEX event_outbox_recent ON event_outbox (org_id, created_at DESC);

CREATE TABLE event_subscriptions (
  org_id         text NOT NULL,
  user_id        text NOT NULL,
  event_types    text[] NOT NULL CHECK (cardinality(event_types) BETWEEN 1 AND 2),
  delivery       text NOT NULL CHECK (delivery IN ('poll', 'webhook')),
  webhook_url    text CHECK (length(webhook_url) <= 500),
  signing_secret text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id),
  CHECK ((delivery = 'webhook') = (webhook_url IS NOT NULL AND signing_secret IS NOT NULL))
);

CREATE TABLE monthly_threshold_alerts (
  org_id     text NOT NULL,
  month_key  text NOT NULL CHECK (month_key ~ '^[0-9]{4}-[0-9]{2}$'),
  event_id   text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, month_key)
);

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_outbox
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE event_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_subscriptions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE monthly_threshold_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE monthly_threshold_alerts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON monthly_threshold_alerts
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON event_outbox TO stockroom_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON event_subscriptions TO stockroom_app;
GRANT SELECT, INSERT ON monthly_threshold_alerts TO stockroom_app;
REVOKE TRUNCATE ON event_outbox, event_subscriptions, monthly_threshold_alerts FROM PUBLIC;
REVOKE TRUNCATE ON event_outbox, event_subscriptions, monthly_threshold_alerts FROM CURRENT_USER;

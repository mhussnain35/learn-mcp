-- 0017: Stockroom Inventory (step 21).
--
-- New tables only. The earlier sales tables stay where they are, because the
-- step 11 to 20 servers share this database and still use them. Nothing here
-- changes or grants anything on them.
--
-- 3NF design:
--   suppliers        one row per supplier
--   stock_items      one row per product we stock; the supplier is a foreign key
--   stock_movements  every change to stock, append only. On hand is the SUM of
--                    a product's movements, so no copy of the count can drift.
--   purchase_orders  one row per order to a supplier
--   po_lines         one row per product on an order
-- unit_cost on po_lines repeats the item's cost on purpose: it is the price on
-- the day of the order and must not change when the catalog cost does.
-- Every table carries org_id, and org_id is part of every key and foreign key.

CREATE TABLE suppliers (
  org_id          text NOT NULL,
  supplier_id     text NOT NULL,
  name            text NOT NULL CHECK (length(trim(name)) > 0),
  email           text,
  lead_time_days  integer NOT NULL DEFAULT 7 CHECK (lead_time_days BETWEEN 0 AND 365),
  terms           text NOT NULL DEFAULT '' CHECK (length(terms) <= 1000),
  PRIMARY KEY (org_id, supplier_id),
  UNIQUE (org_id, name)
);

CREATE TABLE stock_items (
  org_id         text NOT NULL,
  item_id        text NOT NULL,
  sku            text NOT NULL CHECK (sku ~ '^[A-Za-z0-9._-]{1,40}$'),
  name           text NOT NULL CHECK (length(trim(name)) > 0),
  supplier_id    text NOT NULL,
  unit_cost      numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  reorder_level  integer NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  reorder_qty    integer NOT NULL DEFAULT 1 CHECK (reorder_qty > 0),
  notes          text NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
  PRIMARY KEY (org_id, item_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id)
);

CREATE TABLE stock_movements (
  org_id       text NOT NULL,
  movement_id  bigint GENERATED ALWAYS AS IDENTITY,
  item_id      text NOT NULL,
  qty_change   integer NOT NULL CHECK (qty_change <> 0),
  reason       text NOT NULL CHECK (reason IN ('receipt', 'sale', 'adjustment', 'count')),
  po_id        text,
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, item_id) REFERENCES stock_items (org_id, item_id)
);

CREATE TABLE purchase_orders (
  org_id       text NOT NULL,
  po_id        text NOT NULL,
  supplier_id  text NOT NULL,
  status       text NOT NULL DEFAULT 'pending_approval'
               CHECK (status IN ('pending_approval', 'approved', 'received', 'cancelled')),
  notes        text NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
  created_by   text NOT NULL,
  approved_by  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  approved_at  timestamptz,
  received_at  timestamptz,
  PRIMARY KEY (org_id, po_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id)
);

CREATE TABLE po_lines (
  org_id     text NOT NULL,
  po_id      text NOT NULL,
  item_id    text NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  unit_cost  numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, item_id),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, po_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, item_id) REFERENCES stock_items (org_id, item_id)
);

CREATE INDEX stock_items_supplier_idx ON stock_items (org_id, supplier_id);
CREATE INDEX stock_movements_item_idx ON stock_movements (org_id, item_id);
CREATE INDEX purchase_orders_status_idx ON purchase_orders (org_id, status);

-- Purchase orders at or above this total need a manager (admin) to approve
-- them; smaller ones are approved when they are created.
ALTER TABLE company_settings ADD COLUMN po_approval_threshold numeric(14,2) NOT NULL DEFAULT 50000 CHECK (po_approval_threshold >= 0);

-- Row-level security on every new table, forced for the owner too.
ALTER TABLE suppliers        ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_items      ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements  ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders  ENABLE ROW LEVEL SECURITY;
ALTER TABLE po_lines         ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers        FORCE ROW LEVEL SECURITY;
ALTER TABLE stock_items      FORCE ROW LEVEL SECURITY;
ALTER TABLE stock_movements  FORCE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders  FORCE ROW LEVEL SECURITY;
ALTER TABLE po_lines         FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON suppliers
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON stock_items
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON stock_movements
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON purchase_orders
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON po_lines
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Least privilege: the connector reads reference data, adds movements (never
-- edits or deletes one, so history can't be rewritten), and creates and
-- updates purchase orders. It never deletes anything.
GRANT SELECT, INSERT, UPDATE ON suppliers TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON stock_items TO stockroom_app;
GRANT SELECT, INSERT ON stock_movements TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON purchase_orders TO stockroom_app;
GRANT SELECT, INSERT ON po_lines TO stockroom_app;
REVOKE TRUNCATE ON suppliers, stock_items, stock_movements, purchase_orders, po_lines FROM PUBLIC;
REVOKE TRUNCATE ON suppliers, stock_items, stock_movements, purchase_orders, po_lines FROM CURRENT_USER;

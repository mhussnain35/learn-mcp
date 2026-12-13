-- 0006: row-level security on every business table (book lessons 19.8, 19.9).
--
-- The company for a query is app.tenant_id, set by src/tenant.ts with
-- set_config(..., true) inside each tool call's transaction, so it ends with
-- the transaction and a pooled connection never carries it to the next call.
--
-- current_setting('app.tenant_id', true) returns null when nothing is set,
-- and org_id = null is never true, so a query with no company sees no rows
-- and can write none: it fails closed.
--
-- USING decides which rows a query may see, update or delete. WITH CHECK
-- decides which rows it may write. Both compare with the same company.
--
-- FORCE applies the policies to the table's owner too. The policy is for all
-- roles (no TO clause), so the owner's seed script must set the company the
-- same way the Worker does.

ALTER TABLE customers   ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories  ENABLE ROW LEVEL SECURITY;
ALTER TABLE products    ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE customers   FORCE ROW LEVEL SECURITY;
ALTER TABLE categories  FORCE ROW LEVEL SECURITY;
ALTER TABLE products    FORCE ROW LEVEL SECURITY;
ALTER TABLE orders      FORCE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON customers
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON categories
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON products
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON orders
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON order_items
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Row-level security doesn't apply to TRUNCATE, which empties a table for
-- every company at once. Take it away from everyone, the owner included
-- (an owner can still grant it back to itself, so the role test checks it).
REVOKE TRUNCATE ON customers, categories, products, orders, order_items FROM PUBLIC;
REVOKE TRUNCATE ON customers, categories, products, orders, order_items FROM CURRENT_USER;

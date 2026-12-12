-- 0004: third normal form (3NF), the design the server uses.
-- Rule: no column depends on another non-key column.
-- Breaks it in 2NF:
--   orders_2nf: customer_name and customer_city depend on customer_email,
--   not on order_ref. So one customer can carry two cities.
--   products_2nf: category_gst_rate depends on category, not on product_name.
-- Fix: customers and categories become their own tables.
--
-- A copy on purpose: order_items.unit_price repeats the product's price. It
-- is the price at the time of sale, which must not change when the catalog
-- price does, so it is not a 3NF mistake.
--
-- Every row belongs to a company (org_id, the tenant from step 4), and the
-- company is part of every key, so no row can point at another company's row.

CREATE TABLE customers (
  org_id       text NOT NULL,
  customer_id  text NOT NULL,
  name         text NOT NULL CHECK (length(trim(name)) > 0),
  email        text NOT NULL CHECK (email = lower(email) AND email LIKE '%_@_%'),
  city         text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE categories (
  org_id       text NOT NULL,
  category_id  text NOT NULL,
  name         text NOT NULL,
  gst_rate     numeric(4,3) NOT NULL CHECK (gst_rate >= 0 AND gst_rate < 1),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id       text NOT NULL,
  product_id   text NOT NULL,
  category_id  text NOT NULL,
  name         text NOT NULL,
  list_price   numeric(12,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id       text NOT NULL,
  order_id     text NOT NULL,
  customer_id  text NOT NULL,
  order_date   date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id      text NOT NULL,
  order_id    text NOT NULL,
  product_id  text NOT NULL,
  quantity    integer NOT NULL CHECK (quantity > 0),
  unit_price  numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

CREATE INDEX orders_customer_idx ON orders (org_id, customer_id);
CREATE INDEX orders_date_idx ON orders (org_id, order_date);
CREATE INDEX order_items_product_idx ON order_items (org_id, product_id);

-- Load the spreadsheet into a demo company. scripts/seed-org.ts copies it into
-- a real company so a signed-in account sees data.

-- One row per customer. Their name and city are taken from their latest
-- order, so "Karachi Foods" ends up in Hyderabad, where it moved in August.
INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT 'org_demo',
       'cus_' || lpad(row_number() OVER (ORDER BY customer_email)::text, 3, '0'),
       customer_name, customer_email, customer_city
FROM (
  SELECT DISTINCT ON (customer_email) customer_email, customer_name, customer_city
  FROM staging.orders_2nf
  ORDER BY customer_email, order_date DESC, order_ref DESC
) latest;

INSERT INTO categories (org_id, category_id, name, gst_rate)
SELECT 'org_demo',
       'cat_' || lpad(row_number() OVER (ORDER BY category)::text, 3, '0'),
       category, category_gst_rate
FROM (SELECT DISTINCT category, category_gst_rate FROM staging.products_2nf) c;

INSERT INTO products (org_id, product_id, category_id, name, list_price)
SELECT 'org_demo',
       'prd_' || lpad(row_number() OVER (ORDER BY p.product_name)::text, 3, '0'),
       c.category_id, p.product_name, p.list_price
FROM staging.products_2nf p
JOIN categories c ON c.org_id = 'org_demo' AND c.name = p.category;

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT 'org_demo', o.order_ref, c.customer_id, o.order_date
FROM staging.orders_2nf o
JOIN customers c ON c.org_id = 'org_demo' AND c.email = o.customer_email;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT 'org_demo', l.order_ref, p.product_id, l.quantity, l.unit_price
FROM staging.order_lines_2nf l
JOIN products p ON p.org_id = 'org_demo' AND p.name = l.product_name;

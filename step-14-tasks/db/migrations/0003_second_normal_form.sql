-- 0003: second normal form (2NF).
-- Rule: in a table with a composite key, every other column depends on the
-- whole key, not on part of it.
-- Breaks it in sales_1nf (key: order_ref + product_name):
--   order_date, customer_name, customer_email, customer_city depend on
--   order_ref alone; category and category_gst_rate depend on product_name
--   alone. Only quantity and unit_price need both parts.
-- Fix: one table per part of the key, plus the lines that need both.

CREATE TABLE staging.orders_2nf (
  order_ref       text PRIMARY KEY,
  order_date      date NOT NULL,
  customer_name   text NOT NULL,
  customer_email  text NOT NULL,
  customer_city   text NOT NULL
);

CREATE TABLE staging.products_2nf (
  product_name       text PRIMARY KEY,
  category           text NOT NULL,
  category_gst_rate  numeric(4,3) NOT NULL,
  list_price         numeric(12,2) NOT NULL
);

CREATE TABLE staging.order_lines_2nf (
  order_ref     text NOT NULL REFERENCES staging.orders_2nf (order_ref),
  product_name  text NOT NULL REFERENCES staging.products_2nf (product_name),
  quantity      integer NOT NULL,
  unit_price    numeric(12,2) NOT NULL,
  PRIMARY KEY (order_ref, product_name)
);

INSERT INTO staging.orders_2nf
SELECT DISTINCT order_ref, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- The catalog price is today's price: the price on the most recent sale.
INSERT INTO staging.products_2nf
SELECT DISTINCT ON (product_name) product_name, category, category_gst_rate, unit_price
FROM staging.sales_1nf
ORDER BY product_name, order_date DESC, order_ref DESC;

INSERT INTO staging.order_lines_2nf
SELECT order_ref, product_name, quantity, unit_price
FROM staging.sales_1nf;

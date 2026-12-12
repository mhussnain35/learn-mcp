-- 0002: first normal form (1NF).
-- Rule: every cell holds one value, and there are no repeating groups.
-- Breaks it in flat_sales: product_names, categories, category_gst_rates,
-- unit_prices and quantities, which hold "A, B" lists on a few rows.
-- Fix: split each list into its own row, line up the pieces by position, and
-- give every column a real type. The key is (order_ref, product_name).

CREATE TABLE staging.sales_1nf (
  order_ref          text          NOT NULL,
  order_date         date          NOT NULL,
  customer_name      text          NOT NULL,
  customer_email     text          NOT NULL,
  customer_city      text          NOT NULL,
  product_name       text          NOT NULL,
  category           text          NOT NULL,
  category_gst_rate  numeric(4,3)  NOT NULL,
  unit_price         numeric(12,2) NOT NULL,
  quantity           integer       NOT NULL,
  PRIMARY KEY (order_ref, product_name)
);

-- unnest() with several arrays walks them side by side, so the first product
-- lines up with the first category, price and quantity, and so on.
INSERT INTO staging.sales_1nf
SELECT f.order_ref,
       f.order_date::date,
       trim(f.customer_name),
       lower(trim(f.customer_email)),
       trim(f.customer_city),
       trim(x.product_name),
       trim(x.category),
       trim(x.gst_rate)::numeric,
       trim(x.unit_price)::numeric,
       trim(x.quantity)::integer
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_names, ','),
  string_to_array(f.categories, ','),
  string_to_array(f.category_gst_rates, ','),
  string_to_array(f.unit_prices, ','),
  string_to_array(f.quantities, ',')
) AS x(product_name, category, gst_rate, unit_price, quantity);

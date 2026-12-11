-- Paste into Neon console > SQL Editor (branch: step-05, database: neondb) and click Run.
-- Applies db/migrations 0001-0004 in one transaction and records them, so
-- npm run db:migrate later sees them as already applied.
BEGIN;
CREATE TABLE IF NOT EXISTS public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());

-- ===== 0001_staging_flat_sales.sql =====
-- 0001: the flat sales spreadsheet, loaded as-is into staging.flat_sales.
-- One row per order line, every value as text, exactly as exported. The
-- customer's details and the product's category, tax rate and price repeat on
-- every line, and a few rows put two products in one cell.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  line_no          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_ref        text NOT NULL,
  order_date       text NOT NULL,
  customer_name    text NOT NULL,
  customer_email   text NOT NULL,
  customer_city    text NOT NULL,
  product_names    text NOT NULL,
  categories       text NOT NULL,
  category_gst_rates text NOT NULL,
  unit_prices      text NOT NULL,
  quantities       text NOT NULL
);

INSERT INTO staging.flat_sales (order_ref, order_date, customer_name, customer_email, customer_city, product_names, categories, category_gst_rates, unit_prices, quantities) VALUES
  ('SO-2026-0001', '2026-01-03', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '5'),
  ('SO-2026-0002', '2026-01-06', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '8'),
  ('SO-2026-0002', '2026-01-06', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '4'),
  ('SO-2026-0002', '2026-01-06', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '12'),
  ('SO-2026-0002', '2026-01-06', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '12'),
  ('SO-2026-0003', '2026-01-08', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '11'),
  ('SO-2026-0004', '2026-01-09', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '1'),
  ('SO-2026-0004', '2026-01-09', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '6'),
  ('SO-2026-0005', '2026-01-11', 'Bahawalpur Mart', 'bwp@bwpmart.pk', 'Bahawalpur', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '11'),
  ('SO-2026-0006', '2026-01-13', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '6'),
  ('SO-2026-0006', '2026-01-13', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '7'),
  ('SO-2026-0007', '2026-01-16', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '2'),
  ('SO-2026-0007', '2026-01-16', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '9'),
  ('SO-2026-0008', '2026-01-19', 'Bahawalpur Mart', 'bwp@bwpmart.pk', 'Bahawalpur', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '6'),
  ('SO-2026-0009', '2026-01-23', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '10'),
  ('SO-2026-0010', '2026-01-26', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '8'),
  ('SO-2026-0010', '2026-01-26', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '3'),
  ('SO-2026-0010', '2026-01-26', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '7'),
  ('SO-2026-0010', '2026-01-26', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '10'),
  ('SO-2026-0011', '2026-01-30', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '4'),
  ('SO-2026-0011', '2026-01-30', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '12'),
  ('SO-2026-0012', '2026-02-02', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '10'),
  ('SO-2026-0012', '2026-02-02', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '9'),
  ('SO-2026-0013', '2026-02-06', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '10'),
  ('SO-2026-0014', '2026-02-06', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '6'),
  ('SO-2026-0014', '2026-02-06', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '7'),
  ('SO-2026-0015', '2026-02-08', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '5'),
  ('SO-2026-0015', '2026-02-08', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '7'),
  ('SO-2026-0015', '2026-02-08', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '2'),
  ('SO-2026-0016', '2026-02-11', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '4'),
  ('SO-2026-0016', '2026-02-11', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '4'),
  ('SO-2026-0016', '2026-02-11', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '1'),
  ('SO-2026-0016', '2026-02-11', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '4'),
  ('SO-2026-0017', '2026-02-11', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '12'),
  ('SO-2026-0018', '2026-02-13', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '4'),
  ('SO-2026-0018', '2026-02-13', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '8'),
  ('SO-2026-0018', '2026-02-13', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '10'),
  ('SO-2026-0018', '2026-02-13', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '8'),
  ('SO-2026-0019', '2026-02-14', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '10'),
  ('SO-2026-0019', '2026-02-14', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '10'),
  ('SO-2026-0019', '2026-02-14', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '12'),
  ('SO-2026-0019', '2026-02-14', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '10'),
  ('SO-2026-0020', '2026-02-17', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '4'),
  ('SO-2026-0021', '2026-02-19', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '5'),
  ('SO-2026-0021', '2026-02-19', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '11'),
  ('SO-2026-0021', '2026-02-19', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '6'),
  ('SO-2026-0021', '2026-02-19', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '3'),
  ('SO-2026-0022', '2026-02-19', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '7'),
  ('SO-2026-0023', '2026-02-22', 'Bahawalpur Mart', 'bwp@bwpmart.pk', 'Bahawalpur', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '6'),
  ('SO-2026-0024', '2026-02-24', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '3'),
  ('SO-2026-0024', '2026-02-24', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '1'),
  ('SO-2026-0024', '2026-02-24', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '11'),
  ('SO-2026-0024', '2026-02-24', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '8'),
  ('SO-2026-0025', '2026-02-26', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '8'),
  ('SO-2026-0025', '2026-02-26', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '12'),
  ('SO-2026-0025', '2026-02-26', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '12'),
  ('SO-2026-0026', '2026-03-02', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '1'),
  ('SO-2026-0027', '2026-03-04', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '6'),
  ('SO-2026-0027', '2026-03-04', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '9'),
  ('SO-2026-0028', '2026-03-04', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '9'),
  ('SO-2026-0028', '2026-03-04', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '8'),
  ('SO-2026-0028', '2026-03-04', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '3'),
  ('SO-2026-0029', '2026-03-07', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '5'),
  ('SO-2026-0030', '2026-03-07', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '1'),
  ('SO-2026-0030', '2026-03-07', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '8'),
  ('SO-2026-0031', '2026-03-11', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '11'),
  ('SO-2026-0031', '2026-03-11', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '3'),
  ('SO-2026-0032', '2026-03-13', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '2'),
  ('SO-2026-0032', '2026-03-13', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '10'),
  ('SO-2026-0033', '2026-03-15', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '9'),
  ('SO-2026-0033', '2026-03-15', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '4'),
  ('SO-2026-0034', '2026-03-17', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '10'),
  ('SO-2026-0035', '2026-03-19', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '2'),
  ('SO-2026-0035', '2026-03-19', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '11'),
  ('SO-2026-0035', '2026-03-19', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '3'),
  ('SO-2026-0035', '2026-03-19', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '1'),
  ('SO-2026-0036', '2026-03-21', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '3'),
  ('SO-2026-0036', '2026-03-21', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '12'),
  ('SO-2026-0037', '2026-03-23', 'Bahawalpur Mart', 'bwp@bwpmart.pk', 'Bahawalpur', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '9'),
  ('SO-2026-0037', '2026-03-23', 'Bahawalpur Mart', 'bwp@bwpmart.pk', 'Bahawalpur', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '3'),
  ('SO-2026-0038', '2026-03-27', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '6'),
  ('SO-2026-0039', '2026-03-30', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '3'),
  ('SO-2026-0040', '2026-03-31', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '8'),
  ('SO-2026-0040', '2026-03-31', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '6'),
  ('SO-2026-0040', '2026-03-31', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '10'),
  ('SO-2026-0041', '2026-04-03', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '7'),
  ('SO-2026-0042', '2026-04-05', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '2'),
  ('SO-2026-0042', '2026-04-05', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '10'),
  ('SO-2026-0043', '2026-04-07', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '7'),
  ('SO-2026-0044', '2026-04-09', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '5'),
  ('SO-2026-0044', '2026-04-09', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '9'),
  ('SO-2026-0045', '2026-04-11', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '1'),
  ('SO-2026-0046', '2026-04-13', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '7'),
  ('SO-2026-0046', '2026-04-13', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '2'),
  ('SO-2026-0046', '2026-04-13', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '10'),
  ('SO-2026-0047', '2026-04-13', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '6'),
  ('SO-2026-0047', '2026-04-13', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '3'),
  ('SO-2026-0047', '2026-04-13', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '8'),
  ('SO-2026-0047', '2026-04-13', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '2'),
  ('SO-2026-0048', '2026-04-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '8'),
  ('SO-2026-0048', '2026-04-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '4'),
  ('SO-2026-0048', '2026-04-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '2'),
  ('SO-2026-0048', '2026-04-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '3'),
  ('SO-2026-0049', '2026-04-18', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '3'),
  ('SO-2026-0050', '2026-04-22', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '12'),
  ('SO-2026-0050', '2026-04-22', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '9'),
  ('SO-2026-0051', '2026-04-23', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '4'),
  ('SO-2026-0051', '2026-04-23', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '11'),
  ('SO-2026-0052', '2026-04-24', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '12'),
  ('SO-2026-0052', '2026-04-24', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '11'),
  ('SO-2026-0053', '2026-04-26', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '12'),
  ('SO-2026-0053', '2026-04-26', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '12'),
  ('SO-2026-0053', '2026-04-26', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '11'),
  ('SO-2026-0054', '2026-04-26', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '9'),
  ('SO-2026-0054', '2026-04-26', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '6'),
  ('SO-2026-0055', '2026-05-02', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '6'),
  ('SO-2026-0055', '2026-05-02', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '1'),
  ('SO-2026-0056', '2026-05-05', 'Bahawalpur Mart', 'bwp@bwpmart.pk', 'Bahawalpur', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '7'),
  ('SO-2026-0056', '2026-05-05', 'Bahawalpur Mart', 'bwp@bwpmart.pk', 'Bahawalpur', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '7'),
  ('SO-2026-0057', '2026-05-08', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '8'),
  ('SO-2026-0057', '2026-05-08', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '4'),
  ('SO-2026-0057', '2026-05-08', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '4'),
  ('SO-2026-0057', '2026-05-08', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '9'),
  ('SO-2026-0058', '2026-05-09', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '7'),
  ('SO-2026-0059', '2026-05-12', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '2'),
  ('SO-2026-0059', '2026-05-12', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '6'),
  ('SO-2026-0059', '2026-05-12', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '11'),
  ('SO-2026-0060', '2026-05-13', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '4'),
  ('SO-2026-0060', '2026-05-13', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '7'),
  ('SO-2026-0061', '2026-05-13', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '4'),
  ('SO-2026-0061', '2026-05-13', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '11'),
  ('SO-2026-0062', '2026-05-14', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '1'),
  ('SO-2026-0062', '2026-05-14', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '7'),
  ('SO-2026-0063', '2026-05-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '12'),
  ('SO-2026-0064', '2026-05-19', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '1'),
  ('SO-2026-0064', '2026-05-19', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '10'),
  ('SO-2026-0065', '2026-05-22', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '7'),
  ('SO-2026-0066', '2026-05-25', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '9'),
  ('SO-2026-0066', '2026-05-25', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '6'),
  ('SO-2026-0066', '2026-05-25', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '11'),
  ('SO-2026-0067', '2026-05-28', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '9'),
  ('SO-2026-0067', '2026-05-28', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '8'),
  ('SO-2026-0067', '2026-05-28', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '9'),
  ('SO-2026-0068', '2026-05-31', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '6'),
  ('SO-2026-0069', '2026-06-11', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '5'),
  ('SO-2026-0069', '2026-06-11', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '1'),
  ('SO-2026-0070', '2026-06-15', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '5'),
  ('SO-2026-0070', '2026-06-15', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '10'),
  ('SO-2026-0071', '2026-06-17', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '9'),
  ('SO-2026-0072', '2026-06-19', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '4'),
  ('SO-2026-0073', '2026-06-21', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '6'),
  ('SO-2026-0074', '2026-06-24', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '6'),
  ('SO-2026-0075', '2026-06-25', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '2850', '12'),
  ('SO-2026-0075', '2026-06-25', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '2'),
  ('SO-2026-0075', '2026-06-25', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '1'),
  ('SO-2026-0075', '2026-06-25', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '11'),
  ('SO-2026-0076', '2026-06-27', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '11'),
  ('SO-2026-0076', '2026-06-27', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '8'),
  ('SO-2026-0077', '2026-06-29', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '9'),
  ('SO-2026-0078', '2026-07-01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '2'),
  ('SO-2026-0078', '2026-07-01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '2'),
  ('SO-2026-0078', '2026-07-01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '10'),
  ('SO-2026-0079', '2026-07-03', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '7'),
  ('SO-2026-0079', '2026-07-03', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '8'),
  ('SO-2026-0080', '2026-07-05', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '6'),
  ('SO-2026-0081', '2026-07-08', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '9'),
  ('SO-2026-0081', '2026-07-08', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '10'),
  ('SO-2026-0081', '2026-07-08', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '6'),
  ('SO-2026-0081', '2026-07-08', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '9'),
  ('SO-2026-0082', '2026-07-08', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '4'),
  ('SO-2026-0082', '2026-07-08', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '3'),
  ('SO-2026-0082', '2026-07-08', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '10'),
  ('SO-2026-0083', '2026-07-10', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '3'),
  ('SO-2026-0084', '2026-07-12', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '4'),
  ('SO-2026-0085', '2026-07-13', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '8'),
  ('SO-2026-0085', '2026-07-13', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '8'),
  ('SO-2026-0086', '2026-07-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '8'),
  ('SO-2026-0087', '2026-07-16', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '10'),
  ('SO-2026-0088', '2026-07-18', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '2'),
  ('SO-2026-0088', '2026-07-18', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '1'),
  ('SO-2026-0088', '2026-07-18', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '12'),
  ('SO-2026-0088', '2026-07-18', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '6'),
  ('SO-2026-0089', '2026-07-18', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '12'),
  ('SO-2026-0090', '2026-07-24', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '6'),
  ('SO-2026-0090', '2026-07-24', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '9'),
  ('SO-2026-0091', '2026-07-27', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '11'),
  ('SO-2026-0091', '2026-07-27', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '11'),
  ('SO-2026-0092', '2026-07-30', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '11'),
  ('SO-2026-0093', '2026-08-01', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '12'),
  ('SO-2026-0093', '2026-08-01', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '2'),
  ('SO-2026-0094', '2026-08-04', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '3'),
  ('SO-2026-0095', '2026-08-04', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '2'),
  ('SO-2026-0095', '2026-08-04', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '10'),
  ('SO-2026-0096', '2026-08-05', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '9'),
  ('SO-2026-0096', '2026-08-05', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '1'),
  ('SO-2026-0097', '2026-08-07', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '2'),
  ('SO-2026-0098', '2026-08-07', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '8'),
  ('SO-2026-0098', '2026-08-07', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '4'),
  ('SO-2026-0098', '2026-08-07', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '6'),
  ('SO-2026-0098', '2026-08-07', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '6'),
  ('SO-2026-0099', '2026-08-08', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '9'),
  ('SO-2026-0100', '2026-08-10', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Chakki Atta 10kg, Cooking Oil 5L', 'Rice & Grains, Cooking Oil & Ghee', '0.00, 0.18', '1650, 3150', '3, 4'),
  ('SO-2026-0101', '2026-08-11', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '12'),
  ('SO-2026-0101', '2026-08-11', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '9'),
  ('SO-2026-0101', '2026-08-11', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '10'),
  ('SO-2026-0101', '2026-08-11', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '7'),
  ('SO-2026-0102', '2026-08-12', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '11'),
  ('SO-2026-0102', '2026-08-12', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '2'),
  ('SO-2026-0102', '2026-08-12', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '3'),
  ('SO-2026-0103', '2026-08-14', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '8'),
  ('SO-2026-0103', '2026-08-14', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '10'),
  ('SO-2026-0104', '2026-08-14', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '7'),
  ('SO-2026-0105', '2026-08-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '8'),
  ('SO-2026-0105', '2026-08-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '3'),
  ('SO-2026-0105', '2026-08-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '2'),
  ('SO-2026-0105', '2026-08-16', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '12'),
  ('SO-2026-0106', '2026-08-20', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '11'),
  ('SO-2026-0107', '2026-08-23', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '4'),
  ('SO-2026-0108', '2026-08-27', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '12'),
  ('SO-2026-0108', '2026-08-27', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '10'),
  ('SO-2026-0109', '2026-08-27', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '11'),
  ('SO-2026-0110', '2026-08-28', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '6'),
  ('SO-2026-0110', '2026-08-28', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '4'),
  ('SO-2026-0110', '2026-08-28', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '8'),
  ('SO-2026-0111', '2026-08-30', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '11'),
  ('SO-2026-0111', '2026-08-30', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '8'),
  ('SO-2026-0111', '2026-08-30', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '1'),
  ('SO-2026-0112', '2026-08-30', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '10'),
  ('SO-2026-0112', '2026-08-30', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '6'),
  ('SO-2026-0113', '2026-09-02', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '8'),
  ('SO-2026-0113', '2026-09-02', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '6'),
  ('SO-2026-0113', '2026-09-02', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '12'),
  ('SO-2026-0113', '2026-09-02', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '3'),
  ('SO-2026-0114', '2026-09-03', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '12'),
  ('SO-2026-0115', '2026-09-03', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '5'),
  ('SO-2026-0115', '2026-09-03', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '9'),
  ('SO-2026-0115', '2026-09-03', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '4'),
  ('SO-2026-0116', '2026-09-05', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '1'),
  ('SO-2026-0116', '2026-09-05', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '10'),
  ('SO-2026-0116', '2026-09-05', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '7'),
  ('SO-2026-0117', '2026-09-07', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '5'),
  ('SO-2026-0118', '2026-09-09', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Black Tea 950g', 'Tea & Beverages', '0.18', '1980', '5'),
  ('SO-2026-0119', '2026-09-09', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '7'),
  ('SO-2026-0119', '2026-09-09', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '11'),
  ('SO-2026-0120', '2026-09-11', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Mango Juice 1L, Washing Powder 1kg', 'Tea & Beverages, Household Cleaning', '0.18, 0.18', '290, 420', '10, 2'),
  ('SO-2026-0121', '2026-09-13', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '3'),
  ('SO-2026-0122', '2026-09-14', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '7'),
  ('SO-2026-0123', '2026-09-15', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '4'),
  ('SO-2026-0123', '2026-09-15', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '9'),
  ('SO-2026-0124', '2026-09-18', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '3'),
  ('SO-2026-0124', '2026-09-18', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '10'),
  ('SO-2026-0125', '2026-09-20', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '2'),
  ('SO-2026-0126', '2026-09-22', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '9'),
  ('SO-2026-0126', '2026-09-22', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '2'),
  ('SO-2026-0127', '2026-09-22', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '12'),
  ('SO-2026-0127', '2026-09-22', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '3'),
  ('SO-2026-0128', '2026-09-24', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '5'),
  ('SO-2026-0129', '2026-09-24', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '8'),
  ('SO-2026-0130', '2026-09-26', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '9'),
  ('SO-2026-0130', '2026-09-26', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '11'),
  ('SO-2026-0130', '2026-09-26', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '8'),
  ('SO-2026-0130', '2026-09-26', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '2'),
  ('SO-2026-0131', '2026-09-27', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Black Tea 950g', 'Tea & Beverages', '0.18', '2150', '5'),
  ('SO-2026-0132', '2026-09-28', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '9'),
  ('SO-2026-0133', '2026-09-30', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Black Tea 950g', 'Tea & Beverages', '0.18', '2150', '8'),
  ('SO-2026-0133', '2026-09-30', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '11'),
  ('SO-2026-0133', '2026-09-30', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '9'),
  ('SO-2026-0134', '2026-10-02', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '6'),
  ('SO-2026-0134', '2026-10-02', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '6'),
  ('SO-2026-0134', '2026-10-02', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Canola Oil 3L', 'Cooking Oil & Ghee', '0.18', '1890', '2'),
  ('SO-2026-0135', '2026-10-05', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '3'),
  ('SO-2026-0135', '2026-10-05', 'Sialkot Grocers', 'hello@sialkotgrocers.pk', 'Sialkot', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '10'),
  ('SO-2026-0136', '2026-10-07', 'Faisal Super Store', 'faisal@faisalstore.pk', 'Faisalabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '3'),
  ('SO-2026-0137', '2026-10-09', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '10'),
  ('SO-2026-0138', '2026-10-09', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '5'),
  ('SO-2026-0139', '2026-10-11', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '2'),
  ('SO-2026-0140', '2026-10-14', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '3'),
  ('SO-2026-0140', '2026-10-14', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '3'),
  ('SO-2026-0140', '2026-10-14', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '3'),
  ('SO-2026-0140', '2026-10-14', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '8'),
  ('SO-2026-0141', '2026-10-17', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '10'),
  ('SO-2026-0141', '2026-10-17', 'Gujranwala Bazaar', 'orders@gwbazaar.pk', 'Gujranwala', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '5'),
  ('SO-2026-0142', '2026-10-17', 'Rawal Cash & Carry', 'accounts@rawalcc.pk', 'Rawalpindi', 'Banaspati Ghee 1kg', 'Cooking Oil & Ghee', '0.18', '610', '1'),
  ('SO-2026-0143', '2026-10-23', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '10'),
  ('SO-2026-0143', '2026-10-23', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Washing Powder 1kg', 'Household Cleaning', '0.18', '420', '10'),
  ('SO-2026-0143', '2026-10-23', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '6'),
  ('SO-2026-0144', '2026-10-25', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '4'),
  ('SO-2026-0145', '2026-10-27', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '12'),
  ('SO-2026-0146', '2026-11-06', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '11'),
  ('SO-2026-0147', '2026-11-07', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '7'),
  ('SO-2026-0147', '2026-11-07', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '1'),
  ('SO-2026-0148', '2026-11-08', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Black Tea 950g', 'Tea & Beverages', '0.18', '2150', '5'),
  ('SO-2026-0148', '2026-11-08', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '9'),
  ('SO-2026-0148', '2026-11-08', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '3'),
  ('SO-2026-0149', '2026-11-11', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Green Tea 30 Bags, Canola Oil 3L', 'Tea & Beverages, Cooking Oil & Ghee', '0.18, 0.18', '340, 1890', '6, 12'),
  ('SO-2026-0150', '2026-11-13', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '12'),
  ('SO-2026-0151', '2026-11-15', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '2'),
  ('SO-2026-0151', '2026-11-15', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Black Tea 950g', 'Tea & Beverages', '0.18', '2150', '7'),
  ('SO-2026-0152', '2026-11-16', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Cooking Oil 5L, Washing Powder 1kg', 'Cooking Oil & Ghee, Household Cleaning', '0.18, 0.18', '3150, 420', '1, 11'),
  ('SO-2026-0152', '2026-11-16', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '11'),
  ('SO-2026-0153', '2026-11-19', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '9'),
  ('SO-2026-0153', '2026-11-19', 'Lahore Traders Pvt Ltd', 'buy@lahoretraders.pk', 'Lahore', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '5'),
  ('SO-2026-0154', '2026-11-19', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '8'),
  ('SO-2026-0154', '2026-11-19', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '4'),
  ('SO-2026-0155', '2026-11-23', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '7'),
  ('SO-2026-0155', '2026-11-23', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Dishwash Bar 3pk', 'Household Cleaning', '0.18', '230', '12'),
  ('SO-2026-0156', '2026-11-24', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '1'),
  ('SO-2026-0156', '2026-11-24', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Black Tea 950g', 'Tea & Beverages', '0.18', '2150', '10'),
  ('SO-2026-0156', '2026-11-24', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Basmati Rice 5kg', 'Rice & Grains', '0.00', '2450', '6'),
  ('SO-2026-0157', '2026-11-24', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '3'),
  ('SO-2026-0158', '2026-11-26', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '11'),
  ('SO-2026-0158', '2026-11-26', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '6'),
  ('SO-2026-0158', '2026-11-26', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Biryani Masala 50g', 'Spices & Masala', '0.18', '110', '4'),
  ('SO-2026-0159', '2026-11-29', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Red Chilli Powder 400g', 'Spices & Masala', '0.18', '560', '6'),
  ('SO-2026-0159', '2026-11-29', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Daal Chana 1kg', 'Rice & Grains', '0.00', '520', '12'),
  ('SO-2026-0159', '2026-11-29', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '12'),
  ('SO-2026-0159', '2026-11-29', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '10'),
  ('SO-2026-0160', '2026-12-02', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '4'),
  ('SO-2026-0161', '2026-12-02', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Canola Oil 3L, Daal Chana 1kg', 'Cooking Oil & Ghee, Rice & Grains', '0.18, 0.00', '1890, 520', '11, 12'),
  ('SO-2026-0162', '2026-12-04', 'Quetta General Store', 'sales@quettagen.pk', 'Quetta', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '6'),
  ('SO-2026-0163', '2026-12-05', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '7'),
  ('SO-2026-0163', '2026-12-05', 'Multan Wholesale', 'info@multanwholesale.pk', 'Multan', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '9'),
  ('SO-2026-0164', '2026-12-07', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '10'),
  ('SO-2026-0164', '2026-12-07', 'Peshawar Kiryana', 'pk@peshawarkiryana.pk', 'Peshawar', 'Black Tea 950g', 'Tea & Beverages', '0.18', '2150', '11'),
  ('SO-2026-0165', '2026-12-10', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Chakki Atta 10kg', 'Rice & Grains', '0.00', '1650', '9'),
  ('SO-2026-0165', '2026-12-10', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Green Tea 30 Bags', 'Tea & Beverages', '0.18', '340', '11'),
  ('SO-2026-0165', '2026-12-10', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Mango Juice 1L', 'Tea & Beverages', '0.18', '290', '1'),
  ('SO-2026-0165', '2026-12-10', 'Hyderabad Daily Needs', 'dn@hyddaily.pk', 'Hyderabad', 'Cooking Oil 5L', 'Cooking Oil & Ghee', '0.18', '3150', '9'),
  ('SO-2026-0166', '2026-12-10', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Haldi Powder 200g', 'Spices & Masala', '0.18', '240', '3'),
  ('SO-2026-0166', '2026-12-10', 'Karachi Foods', 'orders@karachifoods.pk', 'Hyderabad', 'Sella Rice 10kg', 'Rice & Grains', '0.00', '3900', '9'),
  ('SO-2026-0167', '2026-03-14', 'Islamabad Mart', 'purchase@isbmart.pk', 'Islamabad', 'Saffron 1g', 'Spices & Masala', '0.18', '1200', '2');
INSERT INTO public.schema_migrations (name) VALUES ('0001_staging_flat_sales.sql');

-- ===== 0002_first_normal_form.sql =====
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
INSERT INTO public.schema_migrations (name) VALUES ('0002_first_normal_form.sql');

-- ===== 0003_second_normal_form.sql =====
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
INSERT INTO public.schema_migrations (name) VALUES ('0003_second_normal_form.sql');

-- ===== 0004_third_normal_form.sql =====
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
INSERT INTO public.schema_migrations (name) VALUES ('0004_third_normal_form.sql');
COMMIT;

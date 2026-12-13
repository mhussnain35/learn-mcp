-- 0008: search by meaning with pgvector (step 8).
--
-- pgvector adds a `vector` column type and distance operators to Postgres, so
-- passages and their embeddings live beside the sales data, under the same
-- forced row-level security. There is no separate vector database to keep in
-- step or to secure.
--
-- policy_documents: one row per document a company has (discounts, returns...).
-- policy_passages: one row per rule in a document, with the rule's line number
--   (the citation) and its embedding. vector(1024) matches bge-m3 on Workers
--   AI: a vector of any other length is refused on insert, so a wrong model
--   fails loudly instead of ranking at random.
-- products: gets a plain-sentence description and its embedding, so products
--   can be found by meaning ("something for frying") and not only by name.
--
-- The company is part of every key, so a passage can't point at another
-- company's document.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE policy_documents (
  org_id       text NOT NULL,
  document_id  text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  title        text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text,
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE policy_passages (
  org_id       text NOT NULL,
  document_id  text NOT NULL,
  line         integer NOT NULL CHECK (line >= 1),
  content      text NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 1500),
  embedding    vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

ALTER TABLE products ADD COLUMN description text CHECK (length(description) <= 500);
ALTER TABLE products ADD COLUMN description_embedding vector(1024);

-- One plain sentence per sample product, for every company that has the
-- catalog (each company's copy matches by name). The migration runs as the
-- owner and the tables are forced, so row-level security is lifted for this
-- one statement and put back straight after, in the same transaction.
ALTER TABLE products NO FORCE ROW LEVEL SECURITY;
UPDATE products p SET description = d.description
  FROM (VALUES
    ('Banaspati Ghee 1kg',     'Vegetable ghee for frying, sweets and traditional cooking; stays solid at room temperature.'),
    ('Basmati Rice 5kg',       'Long-grain aged basmati rice for biryani and pulao; cooks fluffy and separate.'),
    ('Biryani Masala 50g',     'Ready spice blend for chicken and mutton biryani; add to the pot with the meat.'),
    ('Black Tea 950g',         'Loose strong black tea leaves for doodh patti and tea stalls; sold in a large resealable pack.'),
    ('Canola Oil 3L',          'Light, neutral cooking oil low in saturated fat, for everyday frying and salads.'),
    ('Chakki Atta 10kg',       'Stone-ground whole wheat flour for rotis and parathas; sold in a 10kg sack.'),
    ('Cooking Oil 5L',         'Refined cooking oil in a 5 litre jar for deep frying, restaurants and large households.'),
    ('Daal Chana 1kg',         'Split chickpeas (chana daal) for daal, kebabs and snacks; needs soaking before cooking.'),
    ('Dishwash Bar 3pk',       'Pack of three dishwashing bars that cut grease and wash dishes by hand.'),
    ('Green Tea 30 Bags',      'Light green tea in 30 tea bags, served hot or chilled; no milk needed.'),
    ('Haldi Powder 200g',      'Ground turmeric for colour and flavour in curries and daal; also used in home remedies.'),
    ('Mango Juice 1L',         'Sweet mango juice in a 1 litre carton, best served chilled; refrigerate after opening.'),
    ('Red Chilli Powder 400g', 'Hot ground red chilli for curries, marinades and chaat; a large pack for shops.'),
    ('Saffron 1g',             'Pure saffron threads for biryani, kheer and sweets; a small, expensive gift-size pack.'),
    ('Sella Rice 10kg',        'Parboiled sella basmati rice in a 10kg bag; holds its shape for large catering pots.'),
    ('Washing Powder 1kg',     'Laundry detergent powder for hand and machine washing of clothes.')
  ) AS d(name, description)
 WHERE p.name = d.name;
ALTER TABLE products FORCE ROW LEVEL SECURITY;

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE policy_passages  ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages  FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector reads, writes and replaces its own company's documents (the
-- admin-only tool), never anyone's else, and nobody may TRUNCATE them.
GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_app;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM CURRENT_USER;

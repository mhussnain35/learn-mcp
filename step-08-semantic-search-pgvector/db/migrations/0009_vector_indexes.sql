-- 0009: HNSW indexes for nearest-neighbour search (step 8).
--
-- HNSW is an approximate index: it finds close neighbours fast on a large
-- table, at the cost of sometimes missing the very closest. At a few thousand
-- passages Postgres still prefers a plain scan, which is fast and exact, so
-- the planner ignores these today (see NOTES.md for the EXPLAIN). They are
-- here so the plan changes by itself once the table grows, without a new
-- migration at the moment search gets slow.
--
-- vector_cosine_ops matches the <=> operator the queries use.

CREATE INDEX policy_passages_embedding_hnsw
  ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw
  ON products USING hnsw (description_embedding vector_cosine_ops);

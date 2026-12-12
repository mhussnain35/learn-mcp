Live URL: https://learn-mcp-step-08.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 08 Notes — Semantic Search with pgvector

## What I Built

- **Passages and embeddings in Postgres (`db/migrations/0008_semantic_search.sql`, `0009_vector_indexes.sql`):** `policy_documents` and `policy_passages` (one row per numbered rule, `vector(1024)` embedding), plus a product `description` and `description_embedding`. Both new tables have forced row-level security with the same `org_id = current_setting('app.tenant_id', true)` policy and the `stockroom_app` grants, and each embedding column has an HNSW index (`vector_cosine_ops`). Applied to the shared `step-08` branch and to `stockroom-enterprise`.
- **Embeddings (`src/ai.ts`):** `@cf/baai/bge-m3` on Workers AI, 1,024 dimensions, sent in batches of 50. Every batch is checked (right count, 1,024 finite numbers each) and fails loudly otherwise. Tests use a small offline embedder (`EMBEDDER=test`), so CI needs no network.
- **Three new tools (`src/server.ts`, `src/policies.ts`):**
  - `search_sales_policy` embeds the question, takes the three nearest passages of the caller's own company and returns each with its document, line and score. Under the threshold it returns an abstain result that tells the model to say the policies don't cover it.
  - `find_products` does the same over product descriptions and returns name, price and score.
  - `add_policy_document` is admin only. It splits a document into numbered rules, embeds them outside the database transaction, then replaces the document in one transaction. The server now has 15 tools.
- **Scripts and data:** `npm run embed` loads each company's own policy set (`data/policies/a` and `b`: three documents of six rules each; A's discount limit is 10%, B's is 5%) and the product descriptions. `npm run eval:retrieval` runs the question set against the real model and prints a threshold sweep.

## Retrieval Evaluation & Threshold Tuning

- **Question set (`evals/retrieval.json`):** 12 questions, six per company, each with five answerable ones (expected document and line) and one off-topic one.
- **Live run (`npm run eval:retrieval`, real bge-m3):**
  - Found **10 / 10** in the top three.
  - Abstained **2 / 2**: the off-topic questions scored 0.44 and 0.39 at best, the answerable ones 0.70 or more.
  - Every threshold from 0.45 to 0.65 gave 10 / 10 and 2 / 2. At 0.70 one answerable question was lost, at 0.75 five.
  - **Threshold chosen: 0.55**, the middle of the safe range. For products I also use 0.55: real matches scored 0.58 to 0.72, but a laptop bag (not in the catalog) still got 0.49 at my first value of 0.45.
- **CI offline run (`evals/run.ts`, test embedder):**
  - Found 10 / 10 and abstained 2 / 2 at 0.25, recorded in `evals/baseline.json`; CI fails if either number drops.

## Indexes (EXPLAIN) & Cost Estimate

- **EXPLAIN (local Postgres 16, pgvector 0.6):** With 18 passages Postgres ignores the HNSW index (Seq Scan, then Sort). With 30,000 passages over 300 companies it uses the index, but the company filter runs **after** the index lookup, so a small company can get fewer than three rows even when it has more passages. Fixes: `hnsw.iterative_scan` (pgvector 0.8), an index per big company, or partitions.
- **Cost estimate:**
  - Embedding: bge-m3 costs about $0.012 per million input tokens, so 1,000 passages of about 40 tokens (40,000 tokens) cost roughly $0.0005; the free allowance is 10,000 neurons a day.
  - Storage: the HNSW index took about 7.8 KB per vector, on top of 4 KB per vector in the table.

## Verification

- `npm run typecheck`: passed with 0 errors.
- `npm test`: 137 / 137 passed with a real pgvector Postgres, including 14 in `test/search.test.ts` and the question set.
- Two planted bugs, both caught: a passage query without its `org_id` filter failed the query check, and a `USING (true)` policy on `policy_passages` failed 5 tests.
- Deployed to Cloudflare Workers: `https://learn-mcp-step-08.httpshussnainkhanworkersdev.workers.dev/mcp`.
- Tested in **Claude** (`claude.png`, company A on the shared tier) and **ChatGPT** (`chatgpt.png`, company B `cg98OHVUV7M24K091tAzpcDHj6kZKXjB` on the dedicated tier): each cited its own company's discount rules (A 10%, B 5% then 8% with the branch manager) and abstained on the dress code question.

Tenant isolation: passages and embeddings are under forced row-level security; tests prove one company's search never returns another's passage, B's passages exist only in the dedicated database, and a write for another company is refused.

Practice: FILL IN

Defence: FILL IN

## In My Words

The server now answers questions about a company's own rules by meaning, not by exact words. Every answer says which document and line it came from, and when the rules don't cover a question it says so plainly. Each company only ever searches its own rules.

## Reflection

- **What I learned:** How to search by meaning with embeddings in Postgres, and that a search tool must be able to say "I don't know", which a threshold picked from real scores makes possible.
- **What was hard and how I got past it:** Choosing the threshold. I ran a fixed question set on the real model, looked at where answers and off-topic questions fell, and picked the middle of the range.
- **What I will learn next on my own:** Search by words beside search by meaning for product codes, and per-company indexes so a small company never loses results to the index.

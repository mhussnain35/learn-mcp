Live MCP URL: https://learn-mcp-step-05.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 05: Relational Databases and Normal Forms with Neon — Notes

## Setup, Migrations, Seed, and Deploy

1. In the Neon console, create a project, a branch named **`step-05`** and a **`dev`** branch from it, and copy the `step-05` connection string (pooling off).
2. Create Step 05's own D1 auth database and apply the auth schema:
   ```bash
   nvm use 24
   cd step-05-relational-databases
   npm install
   npx cf d1 create --name learn-mcp-step-05-auth
   npx cf d1 migrations apply 2e11bd33-a192-4f46-a74b-bf82157d58af --local
   npx cf d1 migrations apply 2e11bd33-a192-4f46-a74b-bf82157d58af
   ```
   `cloudflare.config.ts` binds `AUTH_DB` to the new D1 ID. The KV `NOTES` binding is gone.
3. Create local `.dev.vars` from `.dev.vars.example` (never commit `.dev.vars`) with `DATABASE_URL` and `BETTER_AUTH_SECRET`, then apply the Neon migrations and run the tests:
   ```bash
   npm run db:migrate   # Neon Postgres 0001..0004 migrations
   npm test             # 45 tests on a throwaway local Postgres
   ```
   The scripts reach Neon over WebSockets on port 443 with IPv4, because my network blocks port 5432 and has no IPv6.
4. Deploy with both secrets passed in a temporary file:
   ```bash
   umask 077
   printf 'BETTER_AUTH_SECRET=%s\n' "$(openssl rand -base64 32)" > /tmp/step05.secrets
   grep '^DATABASE_URL=' .dev.vars >> /tmp/step05.secrets
   npx cf deploy --secrets-file /tmp/step05.secrets
   rm /tmp/step05.secrets
   ```
5. After signing in from Claude/ChatGPT (which creates your personal company), seed the sample sales into your company:
   ```bash
   npx cf d1 query 2e11bd33-a192-4f46-a74b-bf82157d58af --sql 'SELECT m."organizationId" FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE u."email" = ?' --params <your-email>
   npm run db:seed -- <your-org-id>
   ```

## Normalization Walkthrough (Flat Spreadsheet → 1NF → 2NF → 3NF)

1. **Flat Spreadsheet (`0001_staging_flat_sales.sql` → `staging.flat_sales`)**
   - 331 text rows, one per order line, repeating customer details, product details and category GST rates.
   - **Update anomaly:** Karachi Foods moved to Hyderabad in August, but only the new rows say so, leaving two cities.
   - **Insert anomaly:** A new product can't be added until someone orders it.
   - **Delete anomaly:** Saffron 1g was sold once; deleting that order erases the product.

2. **First Normal Form — 1NF (`0002_first_normal_form.sql` → `staging.sales_1nf`)**
   - **Rule:** One value per cell, no repeating groups.
   - **Fix:** 5 rows packed two products into one cell (`"Chakki Atta 10kg, Cooking Oil 5L"`). `unnest()` splits them into one typed row each, keyed by `(order_ref, product_name)`.

3. **Second Normal Form — 2NF (`0003_second_normal_form.sql`)**
   - **Rule:** Every non-key column depends on the whole composite key.
   - **Fix:** Moved order date and customer fields (depend on `order_ref` only) to `orders_2nf`, and category, GST rate and price (depend on `product_name` only) to `products_2nf`. `order_lines_2nf` keeps quantity and unit price.

4. **Third Normal Form — 3NF (`0004_third_normal_form.sql`)**
   - **Rule:** No non-key column depends on another non-key column.
   - **Fix:** Extracted `customers` (name and city depend on the email, not the order) and `categories` (GST rate depends on the category, not the product). Karachi Foods now has one city: Hyderabad.
   - **Copy on purpose:** `order_items.unit_price` keeps the price at the time of sale. Cooking Oil 5L rose from 2850 to 3150 in July; old orders keep 2850.
   - **Multi-tenancy:** `org_id` leads every primary key and foreign key, so no row can point at another company's row.

## Entity-Relationship Diagram (3NF)

```mermaid
erDiagram
    customers ||--o{ orders : places
    categories ||--o{ products : groups
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "sold as"

    customers {
        text org_id PK
        text customer_id PK
        text name
        text email UK
        text city
    }
    categories {
        text org_id PK
        text category_id PK
        text name UK
        numeric gst_rate
    }
    products {
        text org_id PK
        text product_id PK
        text category_id FK
        text name UK
        numeric list_price
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        text order_id PK
        text product_id PK
        int quantity
        numeric unit_price
    }
```

## Test Prompts (Claude & ChatGPT)
1. *"Explain how Stockroom's sales database is organized, and why order_items keeps its own unit_price."*
2. *"Who were our top 5 customers this year, and what are our top products by revenue?"*
3. *"Show monthly revenue for 2026 and tell me which customers haven't ordered in the last 90 days."*
4. *"Why did the old spreadsheet give Karachi Foods two different cities? Compare the old flat table against the normalized schema."*

## In My Words
Stockroom's server now answers real sales questions, like best customers, top products and revenue by month, from a Postgres database on Neon. The model can only pick from ten questions I wrote and reviewed, and it only ever sees the signed-in company's sales. It can also explain the tables and show why the old spreadsheet gave wrong answers.

## Reflection
- **What I learned:** How to take a messy spreadsheet through 1NF, 2NF and 3NF, and why keeping the sale price on each order line is a copy on purpose, not a mistake.
- **What was hard and how I got past it:** Seeing which normal form a column breaks. Asking "what does this column really depend on: the order, the product or the customer?" made each split clear.
- **What I will learn next on my own:** Row-level security in Postgres, so the database itself blocks one company from reading another's rows, not just my queries.

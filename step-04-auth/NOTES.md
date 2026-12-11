Live MCP URL: https://learn-mcp-step-04.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 04: Adding Authorization with Better Auth and D1 — Notes

## Setup, Migrate, and Deploy

1. Create Step 04's own KV namespace and D1 database:
   ```bash
   nvm use 24
   cd step-04-auth
   npm install
   npx cf kv namespaces create --title learn-mcp-step-04-notes
   npx cf d1 create --name learn-mcp-step-04-auth
   ```
   `cloudflare.config.ts` binds `NOTES` to KV `c8908e0963dd4c888a5f8088e434d295` and `AUTH_DB` to D1 `27323bb8-5472-4ab6-9785-5b0b88a414ac`.

2. Apply the Better Auth D1 migrations (local first, then remote):
   ```bash
   npx cf d1 migrations apply 27323bb8-5472-4ab6-9785-5b0b88a414ac --local
   npx cf d1 migrations apply 27323bb8-5472-4ab6-9785-5b0b88a414ac
   ```
   The schema comes from `npm run auth:generate`, which reads the plugins in `src/auth.ts` through `auth.cli.ts`.

3. Typecheck and test:
   ```bash
   npm run typecheck
   npm test
   ```

4. First deploy with the secret in a temporary file (never commit secrets):
   ```bash
   umask 077
   printf 'BETTER_AUTH_SECRET=%s\n' "$(openssl rand -base64 32)" > /tmp/step04.secrets
   npx cf deploy --secrets-file /tmp/step04.secrets
   rm /tmp/step04.secrets
   ```
   After the Worker exists, `npm run deploy` is enough.

## Security & Architecture Notes
- **OAuth 2.1 + MCP Discovery:** `mcp()` from `@better-auth/mcp` is the OAuth server. It serves `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server/api/auth`. A call to `/mcp` with no token gets `401` with a `WWW-Authenticate` header that points to the protected-resource metadata.
- **Client Registration:** `cimd()` (`metadataProfile: "mcp-2026-07-28"`) with my own Workers fetcher in `src/cimd-fetch.ts`. It only fetches HTTPS domain names, never follows `301/302/303/307/308` redirects, and lets `304 Not Modified` through for cache revalidation. Dynamic Client Registration stays on as the fallback.
- **Identity & Live Role Check:** `requireMcpAuth` checks the JWT's signature, issuer, audience (`/mcp`) and expiry. `userId` comes from `sub` and `orgId` from `org_id` (the company picked at sign-in), never from tool arguments. The role (`admin` or `member`) is read from D1's `member` table on every request, so removal works on the next call.
- **Per-User Isolation:** Every KV key is `org:<orgId>:user:<userId>:note:<noteId>` across all tools and `note://{id}` resources. `list_company_members` is admin-only and reads only the caller's company. Sign-in and sign-up are rate limited per IP, stored in D1.

## In My Words
Stockroom's notes server now needs a sign-in. Each sales rep creates an account, gets their own company, and only ever sees their own notes, from Claude or ChatGPT. Admins can also see who is in their company and what role each person has.

## Reflection
- **What I learned:** How an MCP server becomes an OAuth-protected resource, and how the token tells the server who is calling and for which company.
- **What was hard and how I got past it:** The first deploy failed because a secret can't be set on a Worker that doesn't exist yet. Deploying with `--secrets-file` from a temp file in `/tmp` created the Worker and the secret together.
- **What I will learn next on my own:** How to invite teammates into a company and test what each role can and can't do, so the admin-only tool is checked from both sides.

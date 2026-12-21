import { existsSync } from "node:fs";
import { bindings, defineConfig, exports } from "cf/config";

// The Worker's public URL: the OAuth issuer and the base of /mcp. `cf dev`
// runs in "development" mode on Vite's port, so sign-in works locally too.
const DEV_URL = "http://localhost:5173";
const WORKERS_SUBDOMAIN = "hussnainnazir"; // account 2's workers.dev subdomain

// The Hyperdrive config in front of the Neon step-11 branch, as the
// connector role, with query caching off. Made with
// `npx cf hyperdrive create --body "$(cat hyperdrive.json)"` (see NOTES.md).
const HYPERDRIVE_ID = "ee06c5a2565b49fd97bc7f775c22d535";

// The enterprise company's own Neon database (its own Neon project), as its
// own connector role, with query caching off. See TENANCY.md.
const HYPERDRIVE_ENTERPRISE_ID = "f4cbed950fe84ee68996177241807962";

// Workers KV for small per-company data that may be a minute stale: company
// settings and each company's tier, under org:<orgId>:... keys.
const CACHE_KV_ID = "3b1d6d4ec8354a5ab2d691a1ca56f914";

/**
 * `cf dev` has no Hyperdrive, so locally each binding connects straight to a
 * database from the git-ignored .dev.vars: the connector role on the
 * step-11-dev branch (LOCAL_HYPERDRIVE_URL) and on the enterprise database
 * (LOCAL_HYPERDRIVE_URL_ENTERPRISE). Never in this file.
 */
function localConnectionString(name: string, fallback?: string): string {
  if (!process.env.LOCAL_HYPERDRIVE_URL && existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
  const url = process.env[name] ?? (fallback ? process.env[fallback] : undefined);
  if (!url) {
    throw new Error(`npm run dev needs ${name} in .dev.vars: the connector role's connection string (see .dev.vars.example).`);
  }
  return url;
}

// Step 19 (kept in step 20): three environments from one config, picked with `cf deploy --mode`.
//   development (cf dev)            localhost, local databases from .dev.vars
//   staging     (npm run deploy:staging)     learn-mcp-step-21-staging, its own Durable Objects and secret
//   production  (npm run deploy:production)  learn-mcp-step-21
// Everything that holds per-environment state is named after the
// Worker, so staging can never take production's queue messages. The D1, KV
// and Hyperdrive resources are reused across environments (the account is at
// its Hyperdrive limit); data stays apart by company, and ENVIRONMENTS in
// RELEASE_CHECKLIST.md says what that does and does not isolate.
export default defineConfig(({ mode }) => {
	const WORKER = mode === "staging" ? "learn-mcp-step-21-staging" : "learn-mcp-step-21";
	const PUBLIC_URL = `https://${WORKER}.${WORKERS_SUBDOMAIN}.workers.dev`;
	return {
	worker: {
		name: WORKER,
		compatibilityDate: "2026-12-19",
		// No nodejs_compat flag: Node.js compatibility is on by default from
		// 2026-08-04, which node-postgres (pg) needs for Cloudflare's TCP sockets.
		entrypoint: "src/index.ts",
		// Step 17 (kept in step 20): Workers Logs and traces on, every request sampled (the
		// server is small; lower this if traffic grows). Query strings are
		// removed from logged URLs. See OBSERVABILITY.md.
		observability: {
			enabled: true,
			headSamplingRate: 1,
			redactQueryString: true,
			traces: { enabled: true, headSamplingRate: 1 },
		},
		// One UserState object per signed-in user (draft order, write-call
		// count). SQLite-backed, the storage new classes should use. The Worker
		// reaches it through its own exports, so it needs no binding.
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			// Step 20: one CompanyUsage object per company ("org:<orgId>"): a copy of
			// the company's plan and this month's usage, counted one call at a time.
			CompanyUsage: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			// Auth data only: users, sessions, companies, OAuth clients and tokens.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-11-auth",
				id: "76fbd51e-7c77-4311-b148-4632acc24aa6",
			}),
			BETTER_AUTH_URL: bindings.text(mode === "development" ? DEV_URL : PUBLIC_URL),
			// Deployed: passed with --secrets-file on the first deploy.
			// Local: read from the git-ignored .dev.vars.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Step 20: Stripe, TEST mode only. Both are passed with --secrets-file
			// (made by scripts/stripe-setup.ts, kept outside the repo). Local: .dev.vars.
			STRIPE_SECRET_KEY: bindings.secret(),
			STRIPE_WEBHOOK_SECRET: bindings.secret(),
			// "off" for the ChatGPT directory listing: limits stay, plans and upgrade links go.
			BILLING_UPGRADE_LINKS: bindings.text("on"),
			// Business data. The Worker holds no Neon connection string: it
			// gets one per request from Hyperdrive's pool.
			// Shared tier: the shared tables in the Neon step-11 branch.
			HYPERDRIVE: bindings.hyperdrive({
				id: HYPERDRIVE_ID,
				...(mode === "development" ? { dev: { connectionString: localConnectionString("LOCAL_HYPERDRIVE_URL") } } : {}),
			}),
			// Dedicated tier: one binding per dedicated company's database,
			// named in that company's tenants row. Locally it falls back to the
			// dev branch if no enterprise database is set.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: HYPERDRIVE_ENTERPRISE_ID,
				...(mode === "development"
					? { dev: { connectionString: localConnectionString("LOCAL_HYPERDRIVE_URL_ENTERPRISE", "LOCAL_HYPERDRIVE_URL") } }
					: {}),
			}),
			CACHE: bindings.kv({ id: CACHE_KV_ID }),
		},
	},
	};
});

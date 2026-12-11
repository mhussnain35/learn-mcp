import { existsSync } from "node:fs";
import { bindings, defineConfig } from "cf/config";

// The Worker's public URL: the OAuth issuer and the base of /mcp. `cf dev`
// runs in "development" mode on Vite's port, so sign-in works locally too.
const PUBLIC_URL = "https://learn-mcp-step-06.httpshussnainkhanworkersdev.workers.dev";
const DEV_URL = "http://localhost:5173";

// The Hyperdrive config in front of the Neon step-06 branch, as the
// connector role, with query caching off. Made with
// `npx cf hyperdrive create --body "$(cat hyperdrive.json)"` (see NOTES.md).
const HYPERDRIVE_ID = "38b49bfa19fa4ef794c79e6006a2c647";

/**
 * `cf dev` has no Hyperdrive, so locally the binding connects straight to
 * the database in LOCAL_HYPERDRIVE_URL: the connector role on the step-06-dev
 * branch, with its password. It lives in the git-ignored .dev.vars, never in
 * this file.
 */
function localConnectionString(): string {
  if (!process.env.LOCAL_HYPERDRIVE_URL && existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
  const url = process.env.LOCAL_HYPERDRIVE_URL;
  if (!url) {
    throw new Error("npm run dev needs LOCAL_HYPERDRIVE_URL in .dev.vars: the connector role on the step-06-dev branch (see .dev.vars.example).");
  }
  return url;
}

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-06",
		compatibilityDate: "2026-12-11",
		// No nodejs_compat flag: Node.js compatibility is on by default from
		// 2026-08-04, which node-postgres (pg) needs for Cloudflare's TCP sockets.
		entrypoint: "src/index.ts",
		env: {
			// Auth data only: users, sessions, companies, OAuth clients and tokens.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-06-auth",
				id: "8f8184a2-79a1-48a4-b528-3ebe3971d646",
			}),
			BETTER_AUTH_URL: bindings.text(mode === "development" ? DEV_URL : PUBLIC_URL),
			// Deployed: passed with --secrets-file on the first deploy.
			// Local: read from the git-ignored .dev.vars.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Business data. The Worker holds no Neon connection string: it
			// gets one per request from Hyperdrive's pool.
			HYPERDRIVE: bindings.hyperdrive({
				id: HYPERDRIVE_ID,
				...(mode === "development" ? { dev: { connectionString: localConnectionString() } } : {}),
			}),
		},
	},
}));

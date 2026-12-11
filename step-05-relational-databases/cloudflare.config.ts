import { bindings, defineConfig } from "cf/config";

// The Worker's public URL: the OAuth issuer and the base of /mcp. `cf dev`
// runs in "development" mode on Vite's port, so sign-in works locally too.
const PUBLIC_URL = "https://learn-mcp-step-05.httpshussnainkhanworkersdev.workers.dev";
const DEV_URL = "http://localhost:5173";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-11",
		// node-postgres (pg) needs Node's APIs; on Workers it connects
		// through Cloudflare's TCP sockets.
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		env: {
			// Auth data only: users, sessions, companies, OAuth clients and tokens.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-05-auth",
				id: "2e11bd33-a192-4f46-a74b-bf82157d58af",
			}),
			BETTER_AUTH_URL: bindings.text(mode === "development" ? DEV_URL : PUBLIC_URL),
			// Deployed: passed with --secrets-file on the first deploy.
			// Local: read from the git-ignored .dev.vars.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The Neon step-05 branch's connection string. Step 6 replaces it
			// with Hyperdrive.
			DATABASE_URL: bindings.secret(),
		},
	},
}));

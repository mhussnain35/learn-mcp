import { bindings, defineConfig } from "cf/config";

// The Worker's public URL: the OAuth issuer and the base of /mcp. `cf dev`
// runs in "development" mode on Vite's port, so sign-in works locally too.
const PUBLIC_URL = "https://learn-mcp-step-04.httpshussnainkhanworkersdev.workers.dev";
const DEV_URL = "http://localhost:5173";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-11",
		entrypoint: "src/index.ts",
		env: {
			// Notes for this step only (learn-mcp-step-04-notes).
			NOTES: bindings.kv({ id: "c8908e0963dd4c888a5f8088e434d295" }),
			// Auth data only: users, sessions, companies, OAuth clients and tokens.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-04-auth",
				id: "27323bb8-5472-4ab6-9785-5b0b88a414ac",
			}),
			BETTER_AUTH_URL: bindings.text(mode === "development" ? DEV_URL : PUBLIC_URL),
			// Deployed: set with `npx cf workers secrets update BETTER_AUTH_SECRET`.
			// Local: read from the git-ignored .dev.vars.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));

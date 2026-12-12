/**
 * npm run db:connector                                (the shared step-10 branch)
 * npm run db:connector -- --db HYPERDRIVE_ENTERPRISE  (a dedicated company's database)
 *
 * Sets up the connector role's password for one database without it ever
 * being typed, pasted or shown. Safe to run more than once; each run does
 * what is still missing:
 *
 * 1. No saved password yet: makes a random one, sets it on stockroom_app in
 *    that database, checks the role can't skip row-level security, and saves
 *    it in .dev.vars (CONNECTOR_PASSWORD, or CONNECTOR_PASSWORD_<NAME>).
 * 2. No hyperdrive.json (or one with placeholders): writes the Hyperdrive
 *    request for that database (direct host, not the pooler; caching off).
 * 3. The local connection for `npm run dev`: LOCAL_HYPERDRIVE_URL on the
 *    step-10-dev branch (once DEV_DATABASE_URL is set), or
 *    LOCAL_HYPERDRIVE_URL_<NAME> on the dedicated database.
 *
 * It prints what it did, never the password.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect, describeTarget, suffixOf, targetBinding } from "./env.ts";

const DEV_VARS = ".dev.vars";
const HYPERDRIVE_FILE = "hyperdrive.json";

function readVars(): Map<string, string> {
  const vars = new Map<string, string>();
  if (!existsSync(DEV_VARS)) return vars;
  for (const line of readFileSync(DEV_VARS, "utf8").split("\n")) {
    const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (match) vars.set(match[1], match[2]);
  }
  return vars;
}

/** Set one line in .dev.vars, keeping every other line as it is. */
function setVar(name: string, value: string): void {
  const lines = existsSync(DEV_VARS) ? readFileSync(DEV_VARS, "utf8").split("\n") : [];
  const at = lines.findIndex((l) => l.startsWith(`${name}=`));
  if (at >= 0) lines[at] = `${name}=${value}`;
  else {
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push(`${name}=${value}`, "");
  }
  writeFileSync(DEV_VARS, lines.join("\n"), { mode: 0o600 });
}

/** The direct host: Hyperdrive does its own pooling, so it skips Neon's pooler. */
function directHost(url: string): string {
  return new URL(url).hostname.replace("-pooler.", ".");
}

const binding = targetBinding();
const dedicated = binding !== "HYPERDRIVE";
const suffix = dedicated ? `_${suffixOf(binding)}` : "";
const ownerVar = dedicated ? `TENANT_DATABASE_URL${suffix}` : "DATABASE_URL";
const passwordVar = `CONNECTOR_PASSWORD${suffix}`;
const localVar = `LOCAL_HYPERDRIVE_URL${suffix}`;
const step = (JSON.parse(readFileSync("package.json", "utf8")) as { name: string }).name; // learn-mcp-step-10
const hyperdriveName = dedicated ? `${step}-${suffixOf(binding).toLowerCase().replace(/_/g, "-")}-neon` : `${step}-neon`;

const vars = readVars();
const ownerUrl = vars.get(ownerVar) ?? process.env[ownerVar];
if (!ownerUrl) throw new Error(`${ownerVar} (the owner connection string for ${binding}) is not in .dev.vars.`);

let password = vars.get(passwordVar);

// 1. The connector's password on this database.
if (!password) {
  // base64url is letters, digits, - and _ only, so it is safe inside the
  // SQL string and a URL without escaping. ALTER ROLE can't take a $1 parameter.
  password = randomBytes(24).toString("base64url");
  if (!/^[A-Za-z0-9_-]{32}$/.test(password)) throw new Error("Unexpected password format");

  const client = await connect(ownerUrl);
  try {
    const role = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_app'",
    );
    if (role.rowCount === 0) {
      throw new Error(`Role stockroom_app doesn't exist in this database yet. Run the migrations first (npm run db:migrate${dedicated ? ` -- --db ${binding}` : ""}).`);
    }
    if (role.rows[0].rolsuper || role.rows[0].rolbypassrls) {
      throw new Error("stockroom_app can skip row-level security (rolsuper or rolbypassrls is true). Stop and check migration 0005.");
    }
    await client.query(`ALTER ROLE stockroom_app WITH PASSWORD '${password}'`);
  } finally {
    await client.end();
  }
  setVar(passwordVar, password);
  console.log(`Set a new password for stockroom_app on ${describeTarget(ownerUrl)} (rolsuper false, rolbypassrls false).`);
  console.log(`Saved it in .dev.vars as ${passwordVar}.`);
} else {
  console.log(`stockroom_app already has a password for ${binding} (${passwordVar} in .dev.vars). Skipping.`);
}

// 2. The Hyperdrive request for this database.
const existing = existsSync(HYPERDRIVE_FILE) ? readFileSync(HYPERDRIVE_FILE, "utf8") : null;
if (existing === null || existing.includes("PASTE-HOST-HERE") || existing.includes("PASTE-PASSWORD-HERE")) {
  const request = {
    name: hyperdriveName,
    origin: { scheme: "postgres", host: directHost(ownerUrl), port: 5432, database: new URL(ownerUrl).pathname.slice(1) || "neondb", user: "stockroom_app", password },
    caching: { disabled: true },
  };
  writeFileSync(HYPERDRIVE_FILE, `${JSON.stringify(request, null, 2)}\n`, { mode: 0o600 });
  console.log(`Wrote hyperdrive.json (${hyperdriveName}) for ${directHost(ownerUrl)} as stockroom_app. Create it, then delete the file.`);
} else {
  console.log("hyperdrive.json already exists. Create it (or delete it) before running this for another database.");
}

// 3. The local connection for `npm run dev`.
const localBase = dedicated ? ownerUrl : vars.get("DEV_DATABASE_URL");
if (!localBase) {
  console.log("No DEV_DATABASE_URL yet. After you make step-10-dev, add it to .dev.vars and run this again.");
} else if (!vars.get(localVar)) {
  const local = new URL(localBase);
  local.username = "stockroom_app";
  local.password = password;
  local.hostname = directHost(localBase);
  setVar(localVar, local.toString());
  console.log(`Wrote ${localVar} for ${describeTarget(localBase)} as stockroom_app.`);
} else {
  console.log(`${localVar} is already set. Skipping.`);
}

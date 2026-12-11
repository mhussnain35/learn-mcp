/**
 * npm run db:connector
 *
 * Sets up the connector role's password without it ever being typed, pasted
 * or shown. Safe to run more than once; each run does what is still missing:
 *
 * 1. No CONNECTOR_PASSWORD in .dev.vars yet: makes a random one, sets it on
 *    stockroom_app on the step-06 branch (DATABASE_URL), checks the role can't
 *    skip row-level security, and saves it in .dev.vars.
 * 2. hyperdrive.json still has placeholders: fills in the step-06 host (the
 *    direct one, not the pooler) and the password.
 * 3. DEV_DATABASE_URL is set but LOCAL_HYPERDRIVE_URL isn't: writes the
 *    connector's URL for the step-06-dev branch, for `npm run dev`. (Make
 *    step-06-dev from step-06 after step 1, so it has the same password.)
 *
 * It prints what it did, never the password.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect, describeTarget } from "./env.ts";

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

const vars = readVars();
const ownerUrl = vars.get("DATABASE_URL") ?? process.env.DATABASE_URL;
if (!ownerUrl) throw new Error("DATABASE_URL (the step-06 owner string) is not in .dev.vars.");

let password = vars.get("CONNECTOR_PASSWORD");

// 1. The password on the step-06 branch.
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
      throw new Error("Role stockroom_app doesn't exist yet. Run `npm run db:migrate` first.");
    }
    if (role.rows[0].rolsuper || role.rows[0].rolbypassrls) {
      throw new Error("stockroom_app can skip row-level security (rolsuper or rolbypassrls is true). Stop and check migration 0005.");
    }
    await client.query(`ALTER ROLE stockroom_app WITH PASSWORD '${password}'`);
  } finally {
    await client.end();
  }
  setVar("CONNECTOR_PASSWORD", password);
  console.log(`Set a new password for stockroom_app on ${describeTarget(ownerUrl)} (rolsuper false, rolbypassrls false).`);
  console.log("Saved it in .dev.vars as CONNECTOR_PASSWORD.");
} else {
  console.log("stockroom_app already has a password (CONNECTOR_PASSWORD in .dev.vars). Skipping.");
}

// 2. hyperdrive.json for the step-06 branch.
if (existsSync(HYPERDRIVE_FILE)) {
  const body = readFileSync(HYPERDRIVE_FILE, "utf8");
  if (body.includes("PASTE-HOST-HERE") || body.includes("PASTE-PASSWORD-HERE")) {
    const filled = body.replace("PASTE-HOST-HERE", directHost(ownerUrl)).replace("PASTE-PASSWORD-HERE", password);
    writeFileSync(HYPERDRIVE_FILE, filled, { mode: 0o600 });
    console.log(`Filled hyperdrive.json for ${directHost(ownerUrl)} as stockroom_app. Create it, then delete the file.`);
  } else {
    console.log("hyperdrive.json is already filled in. Skipping.");
  }
}

// 3. The local connection for `npm run dev`, on the dev branch.
const devUrl = vars.get("DEV_DATABASE_URL");
if (!devUrl) {
  console.log("No DEV_DATABASE_URL yet. After you make step-06-dev, add it to .dev.vars and run this again.");
} else if (!vars.get("LOCAL_HYPERDRIVE_URL")) {
  const local = new URL(devUrl);
  local.username = "stockroom_app";
  local.password = password;
  local.hostname = directHost(devUrl);
  setVar("LOCAL_HYPERDRIVE_URL", local.toString());
  console.log(`Wrote LOCAL_HYPERDRIVE_URL for ${describeTarget(devUrl)} as stockroom_app.`);
} else {
  console.log("LOCAL_HYPERDRIVE_URL is already set. Skipping.");
}

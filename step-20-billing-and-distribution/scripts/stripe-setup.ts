/**
 * npm run stripe:setup
 *
 * One-time Stripe TEST-mode setup for this step. It asks for your Stripe test
 * secret key at a hidden prompt (it starts with sk_test_), then:
 *   1. refuses any key that is not a test key (a live key stops it at once),
 *   2. makes a webhook endpoint for production and one for staging, listening
 *      only to the three events the Worker handles,
 *   3. writes each environment's two secrets to a file OUTSIDE this repo,
 *      readable only by you (chmod 600), ready for `--secrets-file`.
 *
 * Nothing is printed except what was made. The key and the signing secrets
 * never appear in the terminal, in a log, or in any file inside the repo.
 *
 * Files: ~/learn-mcp-secrets/step-20-production.env and step-20-staging.env
 * Run it again any time: it replaces the two endpoints and rewrites the files.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const SUBDOMAIN = "hussnainnazir";
const WORKER = "learn-mcp-step-20";
const EVENTS = ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"];
const TARGETS = [
  { name: "production", url: `https://${WORKER}.${SUBDOMAIN}.workers.dev/stripe/webhook` },
  { name: "staging", url: `https://${WORKER}-staging.${SUBDOMAIN}.workers.dev/stripe/webhook` },
];

/** Reads one line without echoing it. */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput;
    process.stdout.write(question);
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {};
    rl.question("", (answer) => {
      (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = write;
      rl.close();
      process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

async function stripe(key: string, method: string, path: string, body?: Record<string, string | string[]>) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(body ?? {})) {
    if (Array.isArray(v)) v.forEach((item, i) => params.append(`${k}[${i}]`, item));
    else params.append(k, v);
  }
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: body ? params : undefined,
  });
  const json = (await response.json()) as Record<string, any>;
  if (!response.ok) throw new Error(`Stripe said ${response.status} (${json.error?.type ?? "error"}) for ${method} ${path}.`);
  return json;
}

const key = await askHidden("Stripe TEST secret key (starts with sk_test_, typing is hidden): ");
if (!/^sk_test_[A-Za-z0-9]{10,}$/.test(key)) {
  console.error("That is not a Stripe test key. This step uses test mode only: no live keys, ever. Nothing was done.");
  process.exit(1);
}

const dir = join(homedir(), "learn-mcp-secrets");
mkdirSync(dir, { recursive: true, mode: 0o700 });

// Replace any earlier endpoints for these URLs (a webhook's signing secret can be read only when it is made).
const existing = await stripe(key, "GET", "webhook_endpoints?limit=100");
for (const target of TARGETS) {
  for (const old of existing.data.filter((e: { url: string }) => e.url === target.url)) {
    await stripe(key, "DELETE", `webhook_endpoints/${old.id}`);
  }
  const made = await stripe(key, "POST", "webhook_endpoints", { url: target.url, "enabled_events": EVENTS, description: `learn-mcp step 20 ${target.name}` });
  if (typeof made.secret !== "string" || !made.secret.startsWith("whsec_")) throw new Error("Stripe did not return a signing secret.");
  const file = join(dir, `step-20-${target.name}.env`);
  writeFileSync(file, `STRIPE_SECRET_KEY=${key}\nSTRIPE_WEBHOOK_SECRET=${made.secret}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  console.log(`ok   ${target.name}: webhook endpoint made for ${target.url}`);
  console.log(`     secrets written to ${file}`);
}
console.log("Done. Test mode only. Deploy with the command in NOTES.md or from the chat.");

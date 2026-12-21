#!/usr/bin/env bash
# Architecture check (step 17): fails when a change crosses a boundary in
# ARCHITECTURE.md. Run it from the step folder: npm run check:arch. CI runs it
# on every push.
#
# What it CANNOT catch: it searches text, so it misses a boundary crossed by
# building the string at run time (a key assembled from pieces), a driver
# loaded with a dynamic import, or a rule that needs meaning to judge, such as
# "never branch on the tier". It also trusts the file list in each rule, so a
# new file that is allowed to cross must be added here, and that change needs
# its own review. It fails (exit 2) when a folder is missing or a search errors,
# so it can never pass because it looked at nothing.
set -uo pipefail
cd "$(dirname "$0")/.."

for dir in src widgets; do
  [ -d "$dir" ] || { echo "ARCHITECTURE CHECK BROKEN: folder '$dir' is missing"; exit 2; }
done
[ -f ARCHITECTURE.md ] || { echo "ARCHITECTURE CHECK BROKEN: ARCHITECTURE.md is missing"; exit 2; }

failures=0
# Lines every rule skips: comments, and "import type" (code that is erased at build time).
IGNORE_RE=
# rule NAME REGEX ALLOWED_FILES_REGEX FOLDER...
# Fails for every line in FOLDER that matches REGEX in a file outside ALLOWED.
rule() {
  local name="$1" pattern="$2" allowed="$3"; shift 3
  local hits status
  hits=$(grep -rnE --include='*.ts' --include='*.tsx' --exclude='*.generated.ts' -e "$pattern" "$@")
  status=$?
  if [ "$status" -gt 1 ]; then echo "ARCHITECTURE CHECK BROKEN: search failed for rule '$name'"; exit 2; fi
  [ "$status" -eq 0 ] || return 0
  local bad
  bad=$(printf '%s\n' "$hits" | grep -vE "^($allowed):" || true)
  # Comments may talk about a rule without crossing it.
  bad=$(printf '%s\n' "$bad" | grep -vE '^[^:]+:[0-9]+:\s*(//|\*|/\*)' || true)
  [ -z "$IGNORE_RE" ] || bad=$(printf '%s\n' "$bad" | grep -vE "$IGNORE_RE" || true)
  if [ -n "$bad" ]; then
    printf 'FAIL [%s]:\n%s\n' "$name" "$bad"
    failures=$((failures + 1))
  fi
}

# 1. Only the tenant router opens a transaction or sets the company.
rule "Rule 1: only src/router.ts opens a transaction or sets the tenant" \
  "set_config\(|query\(\"(BEGIN|COMMIT|ROLLBACK)\"|app\.tenant_id" \
  "src/router.ts" src

# 2. The database driver is imported (as a value) only by the router.
#    "import type" is fine anywhere: it has no code and opens nothing.
IGNORE_RE='^[^:]+:[0-9]+:import type '
rule "Rule 2: only src/router.ts imports the database driver as a value" \
  "from \"(pg|@neondatabase/serverless)\"|require\(\"(pg|@neondatabase/serverless)\"\)|await import\(\"(pg|@neondatabase/serverless)\"\)" \
  "src/router.ts" src
IGNORE_RE=

# 3. KV keys and Durable Object names come from the tenant helpers.
rule "Rule 3a: only src/tenant.ts spells an org: key or object name" \
  "[\"'\`]org:[\$A-Za-z{]" \
  "src/tenant.ts" src
rule "Rule 3b: only src/user-state-client.ts names a Durable Object" \
  "\.(getByName|idFromName|idFromString|newUniqueId)\(" \
  "src/user-state-client.ts" src
rule "Rule 3c: only src/settings.ts and src/router.ts use the KV cache" \
  "env\.CACHE\." \
  "src/settings.ts|src/router.ts" src

# 4. Secrets are read from env by the code that needs them, nowhere else.
rule "Rule 4a: only auth.ts and server.ts read BETTER_AUTH_SECRET" \
  "BETTER_AUTH_SECRET" \
  "src/auth.ts|src/server.ts" src
rule "Rule 4c: only billing.ts reads the Stripe keys (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET)" \
  "STRIPE_(SECRET_KEY|WEBHOOK_SECRET)" \
  "src/billing.ts" src
rule "Rule 4b: no process.env in the Worker" \
  "process\.env" \
  "NONE" src

# 5. No tool input names a company or user: both come from the verified token.
rule "Rule 5: no orgId or userId field in a tool's schema (src/server.ts)" \
  "\b(orgId|org_id|userId|user_id|tenantId|tenant_id)\??\s*:\s*z\." \
  "NONE" src/server.ts

# 6. Layers: widgets are browser code and never import the server; the
#    server never imports tests, scripts, evals or widgets.
rule "Rule 6a: widgets never import from src" \
  "from \"(\.\./)+src/" \
  "NONE" widgets
rule "Rule 6b: src never imports test, scripts, evals or widgets" \
  "from \"\.\./(test|scripts|evals|widgets)/" \
  "NONE" src

# 7. No connection string with a password in the Worker or its config. Secrets
#    come from bindings and --secrets-file, never from a committed file.
rule "Rule 7: no connection string with credentials in src or cloudflare.config.ts" \
  "postgres(ql)?://[^ \"'\`]+@" \
  "NONE" src cloudflare.config.ts

if [ "$failures" -gt 0 ]; then
  echo "Architecture check FAILED ($failures rule violation(s))."
  exit 1
fi
echo "Architecture check PASSED (all boundary rules satisfied)."

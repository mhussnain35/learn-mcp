#!/usr/bin/env bash
# Environment check (step 21): builds a dry-run deploy for staging and for
# production and fails if the two share a public URL or a queue. Run it with: npm run check:env. CI runs it before any deploy.
#
# What it cannot catch: it reads the binding list the deploy would use, so it
# does not see data in the reused D1, KV and Hyperdrive resources, and it does
# not call Cloudflare (a dry run uploads nothing).
set -uo pipefail
cd "$(dirname "$0")/.."

plan() { # mode
  npx cf deploy --mode "$1" --dry-run 2>&1 || { echo "ENV CHECK BROKEN: dry run failed for mode $1" >&2; exit 2; }
}
staging=$(plan staging); [ $? -eq 0 ] || exit 2
production=$(plan production); [ $? -eq 0 ] || exit 2

line() { printf '%s\n' "$1" | grep -E "$2" | head -1; }
fail=0
check() { # description, condition result
  if [ "$2" = ok ]; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi
}

s_url=$(line "$staging" 'BETTER_AUTH_URL')
p_url=$(line "$production" 'BETTER_AUTH_URL')

[ -n "$s_url" ] && [ -n "$p_url" ] \
  || { echo "ENV CHECK BROKEN: a binding is missing from the dry-run output"; exit 2; }

[ "$s_url" != "$p_url" ] && check "staging and production have different public URLs" ok || check "staging and production have different public URLs" no
[[ "$s_url" == *"-staging"* ]] && check "staging URL is a staging URL" ok || check "staging URL is a staging URL" no
[[ "$p_url" != *"staging"* ]] && check "production URL is not the staging URL" ok || check "production URL is not the staging URL" no
# Stockroom has no queues, so there is nothing that staging and production could share by name.
[[ "$staging$production" != *"Queue"* ]] && check "no queue bindings exist to be shared" ok || check "no queue bindings exist to be shared" no

if [ "$fail" -ne 0 ]; then echo "Environment check FAILED."; exit 1; fi
echo "Environment check PASSED."

#!/usr/bin/env bash
# Environment check (step 20): builds a dry-run deploy for staging and for
# production and fails if the two could touch each other's queues or share a
# public URL. Run it with: npm run check:env. CI runs it before any deploy.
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

s_events=$(line "$staging" 'env\.EVENTS_QUEUE')
p_events=$(line "$production" 'env\.EVENTS_QUEUE')
s_imports=$(line "$staging" 'env\.ORDER_IMPORTS_QUEUE')
p_imports=$(line "$production" 'env\.ORDER_IMPORTS_QUEUE')
s_url=$(line "$staging" 'BETTER_AUTH_URL')
p_url=$(line "$production" 'BETTER_AUTH_URL')

[ -n "$s_events" ] && [ -n "$p_events" ] && [ -n "$s_imports" ] && [ -n "$p_imports" ] && [ -n "$s_url" ] && [ -n "$p_url" ] \
  || { echo "ENV CHECK BROKEN: a binding is missing from the dry-run output"; exit 2; }

[[ "$s_events" == *"learn-mcp-step-20-staging-events"* ]] && check "staging events queue is its own" ok || check "staging events queue is its own" no
[[ "$s_imports" == *"learn-mcp-step-20-staging-order-imports"* ]] && check "staging import queue is its own" ok || check "staging import queue is its own" no
[[ "$p_events" != *"staging"* ]] && check "production events queue is not a staging queue" ok || check "production events queue is not a staging queue" no
[[ "$p_imports" != *"staging"* ]] && check "production import queue is not a staging queue" ok || check "production import queue is not a staging queue" no
[ "$s_url" != "$p_url" ] && check "staging and production have different public URLs" ok || check "staging and production have different public URLs" no
[[ "$p_url" != *"staging"* ]] && check "production URL is not the staging URL" ok || check "production URL is not the staging URL" no

if [ "$fail" -ne 0 ]; then echo "Environment check FAILED."; exit 1; fi
echo "Environment check PASSED."

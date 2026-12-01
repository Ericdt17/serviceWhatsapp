#!/usr/bin/env bash
# Refuses to start the STAGING bot with a .env that could touch production.
# Run by the staging deploy before every restart, and by hand before the first start:
#   bash scripts/check-staging-env.sh .env
#
# Exit 0 = safe to start, 1 = refused (the reason is printed).

set -euo pipefail

ENV_FILE="${1:-.env}"

# Production facts, observed on the shared server on 2026-12-01.
PROD_CLIENT_ID="livsight-bot-staging"   # the production bot's session; the name is misleading
PROD_HEALTH_PORT="3099"
PROD_BACKEND_REGEX='^https?://gateway\.livsight\.com(/|$)'
PROD_LOCAL_GATEWAY_REGEX='^https?://(127\.0\.0\.1|localhost):4000(/|$)'   # production gateway container
LOCAL_TEST_TOKEN="livsight-local-test-secret"
MIN_TOKEN_LENGTH=24

fail() {
  echo "✗ staging .env refused: $1" >&2
  exit 1
}

[ -f "$ENV_FILE" ] || fail "$ENV_FILE is missing. Create it from .envexample.staging first."

# Last value of a key, without surrounding quotes or a Windows line ending.
value() {
  grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d '\r' \
    | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//" || true
}

base="$(value CORE_API_BASE_URL)"
client="$(value CLIENT_ID)"
port="$(value BOT_HEALTH_PORT)"
token="$(value BOT_INTERNAL_TOKEN)"

[ "$(value USE_CORE_API)" = "true" ] || fail "USE_CORE_API must be true"
[ -n "$base" ] || fail "CORE_API_BASE_URL is not set"
echo "$base" | grep -Eq "$PROD_BACKEND_REGEX" && fail "CORE_API_BASE_URL points to the PRODUCTION backend ($base)"
echo "$base" | grep -Eq "$PROD_LOCAL_GATEWAY_REGEX" && fail "CORE_API_BASE_URL points to the production gateway on this server ($base)"

[ -n "$client" ] || fail "CLIENT_ID is not set (the bot would use a default WhatsApp session)"
[ "$client" != "$PROD_CLIENT_ID" ] || fail "CLIENT_ID is the production bot's session ($client)"
echo "$client" | grep -qi "staging" || fail "CLIENT_ID must contain 'staging' (got '$client')"

[ -n "$port" ] || fail "BOT_HEALTH_PORT is not set"
[ "$port" != "$PROD_HEALTH_PORT" ] || fail "BOT_HEALTH_PORT is the production bot's port ($port)"

[ -n "$token" ] || fail "BOT_INTERNAL_TOKEN is not set"
[ "$token" != "$LOCAL_TEST_TOKEN" ] || fail "BOT_INTERNAL_TOKEN is the local test value"
[ "${#token}" -ge "$MIN_TOKEN_LENGTH" ] || fail "BOT_INTERNAL_TOKEN is shorter than $MIN_TOKEN_LENGTH characters"

echo "✓ staging .env looks safe (backend $base, session $client, port $port)"

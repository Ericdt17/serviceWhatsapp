# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

- **`wwebjs-bot/`** — WhatsApp bot (whatsapp-web.js) + optional legacy Express API
- **Core mode** (`USE_CORE_API=true`) — orders go to **backend_core** on a **separate VPS** (not local `deliveries` table)
- **Dashboard** — separate repo on Vercel (`VITE_API_BASE_URL` → core domain)

## Development Commands

```bash
cd wwebjs-bot
npm run dev          # Bot (src/index.js) with nodemon
npm run api:dev      # Legacy API only (src/api/server.js)
npm run test         # Jest unit tests (src/__tests__/unit/)
npm run test:watch   # Jest in watch mode
npm run test:coverage  # With coverage report
npm run migrate      # Legacy DB only; skip with SKIP_MIGRATIONS=true
```

Run a single test file:
```bash
npx jest src/__tests__/unit/parser.test.js
npx jest --testNamePattern "extractPhone"  # match by test name
```

Copy `wwebjs-bot/.envexample` → `.env` before starting.

## Architecture

### Message flow (core mode)

```
WhatsApp message → message / message_create events
  → messageIngress (dedup both events, 400ms window)
  → onMessage (messageHandler.js)
      ├─ handleStaffCommand (staffCommands.js) — #ping, #status, etc.
      ├─ #link → reply group ID for dashboard linking
      ├─ getClientByWhatsappGroup (coreApiClient.js) → keycloakId
      └─ handleDelivery (deliveryHandler.js)
           ├─ parseDeliveryMessage (parser.js) — strict regex parse
           ├─ [fail] looksLikeMalformed → extractDeliveryWithAI (aiDeliveryExtract.js)
           ├─ [fail] FORMAT_REMINDER_ENABLED → msg.reply()
           └─ saveDelivery → coreApiClient.createTransaction()
```

### Core API client (`src/services/coreApiClient.js`)

1. `POST {CORE_API_BASE_URL}/auth/login` → JWT (cached, refreshed 60s before expiry)
2. `GET /api/users/whatsapp/{groupId}` → resolve keycloakId
3. `GET /api/packages?userId={keycloakId}` → catalog (cached 5 min)
4. Catalog match via `src/lib/packageCatalogMatch.js` (exact → fuzzy → AI → pickup fallback)
5. `POST /api/transactions` (multipart/form-data) with `X-User-Id: keycloakId`

### Key lib modules (`src/lib/`)

| File | Purpose |
|------|---------|
| `messageIngress.js` | Deduplicates `message` + `message_create` events by id + fingerprint |
| `orderIdempotency.js` | File-backed dedup of submitted WA message IDs across PM2 restarts |
| `coreApiCircuitBreaker.js` | Opens after N consecutive core API 5xx (default: 5 failures, 15 min cooldown) |
| `failedOrderDeadLetter.js` | Writes failed orders to `failed-orders/` JSON for manual inspection/replay |
| `packageCatalogMatch.js` | Matches parsed item text against client catalog (stock vs pickup) |
| `waReconnect.js` | Exponential back-off reconnect; exits process on LOGOUT/UNPAIRED for PM2 restart |
| `botAlerts.js` | Discord/Slack webhook alerts for disconnect, auth failure, QR stale, heartbeat |
| `botHealthServer.js` | HTTP health endpoint (`/health`) for Uptime Kuma / watchdog cron |
| `botMetrics.js` | In-memory counters (ordersOk, ordersFailed, waReconnects, etc.) |
| `scheduledDeliveryDate.js` | Sets next-day delivery when order arrives after cutoff hour (default 18:00) |
| `waBrowserLink.js` | Watches the link to the WhatsApp browser; on an unexpected close the bot goes not-ready and exits for a clean restart |
| `waSendLock.js` | One in-process lock on every WhatsApp send, with a minimum gap (`WA_SEND_MIN_INTERVAL_MS`). Not reentrant |
| `sendTextLedger.js` | File-backed record of queue sends by `request_id` (`started` → `sent` / `failed`); fails closed if unreadable |
| `waMediaSendPatch.js` | Runtime fix so media sends (PDF, image) work on the pinned library; remove once upstream ships the fix |
| `waSendAllowlist.js` | Optional `WA_SEND_GROUP_ALLOWLIST`: refuses sends to unlisted groups (unset everywhere by decision) |

### Test structure (`src/__tests__/`)

- **`unit/`** — Jest unit tests; run with `npm test`
- **`integration/`** — API route tests using supertest (same Jest run)
- **`db/`** — Real-DB integration tests; run with `jest --config jest.db.config.js`
- **`setEnv.js`** — Loaded before any module; sets `NODE_ENV=test` and `JWT_SECRET`

### whatsapp-web.js version pin

The package is pinned to commit `942d236` (v1.34.7). The pin lives only in `package-lock.json`: `package.json` has no commit ref and the deploy runs `npm install`. Do **not** bump the library or regenerate the lockfile without a full retest on a test account — `ready` events, `#link` and every send depend on it injecting WhatsApp Web's `Store`.

No WA Web HTML version is pinned: `src/index.js` uses a local `webVersionCache` (`./.wwebjs_cache/`), which caches the live WA Web on first run and reuses it on restart.

## Core mode env vars

| Variable | Purpose |
|----------|---------|
| `USE_CORE_API` | `true` → backend_core mode |
| `SKIP_MIGRATIONS` | `true` recommended in core mode |
| `DATABASE_URL` | Optional in core mode; required for legacy bot or `api:dev` |
| `CORE_API_BASE_URL` | Gateway base URL (e.g. `https://livsighttest.didierdjakoua.site`) |
| `CORE_BOT_USERNAME` / `CORE_BOT_PASSWORD` | Bot login credentials (`whatsapp-bot` user) |
| `CLIENT_ID` | WhatsApp session isolation across environments |
| `AI_DELIVERY_FALLBACK_ENABLED` + `OPENAI_API_KEY` | OpenAI fallback when strict parse fails |
| `BOT_ALERT_WEBHOOK_URL` | Discord/Slack webhook for ops alerts |
| `BOT_HEALTH_PORT` / `BOT_HEALTH_BIND` | HTTP health server (default 3099 / 127.0.0.1) |
| `BOT_EXIT_ON_FATAL_DISCONNECT` | Exit on LOGOUT/UNPAIRED so PM2 restarts (default true) |
| `FORMAT_REMINDER_ENABLED` | Reply with format hint when message looks like a malformed delivery |

See `.envexample` for the full list including circuit breaker, idempotency file, and observability vars.

## Staging deploy

See [wwebjs-bot/docs/DEPLOY_STAGING.md](wwebjs-bot/docs/DEPLOY_STAGING.md).
Staff guide: [wwebjs-bot/docs/HOW_THE_BOT_WORKS.md](wwebjs-bot/docs/HOW_THE_BOT_WORKS.md).
Ops runbook: [wwebjs-bot/docs/OPS_RUNBOOK.md](wwebjs-bot/docs/OPS_RUNBOOK.md).
Queued send contract (backend → bot): [wwebjs-bot/docs/WHATSAPP_SEND_CONTRACT.md](wwebjs-bot/docs/WHATSAPP_SEND_CONTRACT.md).

- Bot VPS: PM2 `whatsapp-bot-core` at `/opt/livsight-whatsapp-core`
- Core VPS: `https://livsighttest.didierdjakoua.site`
- CD: `.github/workflows/cd-bot-core.yml`

## Legacy API (optional)

`wwebjs-bot/src/api/server.js` — `/api/v1/*`, JWT cookies, agencies/groups/deliveries. Used when legacy stack runs on bot VPS alongside old `whatsapp-bot`. Not needed in core mode.

## Git commits (Conventional Commits)

When the user asks for a commit, follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/). Same rule as Cursor: `.cursor/rules/conventional-commits.mdc`.

```
<type>[optional scope]: <description>
```

Common types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `ci`, `build`.  
Breaking: `type!:` and/or footer `BREAKING CHANGE: ...`.  
Imperative description, no trailing period. Only commit when asked.

## Linear ↔ GitHub (required before coding)

When work is for a Linear issue (`LIV-N` named by the user, the branch, or a Linear URL):

- **Branch:** use Linear's git branch name; it contains the issue id (e.g. `liv-221`).
- **Commits:** every commit links the issue: `[LIV-N]` in the subject and/or `Refs LIV-N` in the body. Use `Fixes LIV-N` only when the human says the issue is finished.
- **PR title:** Conventional Commit + `[LIV-N]`.
- **PR body:** `Fixes LIV-N` or `Refs LIV-N` near the top.
- **No invented links:** never invent other Linear ids.

## TDD (required)

Same rule as Cursor: `.cursor/rules/tdd.mdc`.

For features and bug fixes: **failing test first → minimal implementation → refactor**. Prefer unit tests under `wwebjs-bot/src/__tests__/unit/` with mocks (no live WhatsApp). Do not implement first and add tests later. Do not skip or delete failing tests to go green.

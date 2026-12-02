# LIV-221 — Reliable queued message sending (WhatsApp bot)

Plan for [LIV-221](https://linear.app/livsight-sarl/issue/LIV-221/whatsapp-bot-implement-reliable-queued-message-sending):
make the bot’s text sender safe for the backend queue to drive. One in-process lock
serializes every send. A queue send leaves a result the backend can look up after a crash
or a retry. The lock is not a second queue. Durability of the queue stays in the backend
([LIV-218](https://linear.app/livsight-sarl/issue/LIV-218/backend-implement-centralized-whatsapp-message-queue)).

**Branch:** `edjou/liv-221-whatsapp-bot-implement-reliable-queued-message`  
**Base for PRs:** `main`  
**Last updated:** 2026-12-01  
**Current phase:** 6 Done with caveats (local run 2026-12-01; two acceptance checks partial, release gate open)

---

## Agent rules (all agents — Cursor, Claude Code, other)

These rules apply to **every** agent working this plan (including Claude Code on Linear).

1. **Propose first → human OK** before any edit to this MD, the Linear issue (text or checkboxes),
   or application code.
2. **Open questions anytime** — pause while unanswered; do not proceed past unresolved questions.
3. **Ask before reading the codebase** when audit/design/impl needs it.
4. **Phases follow Linear checkboxes** — use the [Linear checkbox map](#linear-checkbox-map);
   do not invent out-of-scope work without asking. Propose dropping/editing unnecessary
   checkboxes; apply only after human OK; keep the map in sync.
5. **Linear may be updated by Claude Code too** — re-fetch the issue before flipping boxes;
   only complete still-open items for the finished phase; do not fight other agents’ updates.
6. Honor the [Hard gate](#hard-gate--linear--github-rules-claude-code--any-agent) and
   [Agent handoff protocol](#agent-handoff-protocol-every-phase) below.

---

## Hard gate — Linear ↔ GitHub rules (Claude Code / any agent)

**Do not start coding, continue a phase, or create any commit on this issue unless the same
Linear linking rules as Cursor’s user rule “Linear ↔ GitHub” are configured and will be
applied.** Commits are how the branch links to Linear — missing those rules means work must
not begin, not only that PRs are blocked.

Required rules (must all be true):

| Rule | Requirement |
|---|---|
| Issue signal | Work is explicitly for **LIV-221** (branch, user, or Linear URL) |
| Branch name | Use Linear’s git branch name: `edjou/liv-221-whatsapp-bot-implement-reliable-queued-message` (contains `liv-221`) |
| **Commits (mandatory while coding)** | Conventional Commits, English, imperative; every commit on this work **must** link LIV-221 via subject `[LIV-221]` and/or body/trailer `Refs LIV-221` (use `Fixes LIV-221` only when the human says the issue is finished) |
| PR title | Conventional Commit + `[LIV-221]` (when a PR is requested) |
| PR body | Near the top: `Fixes LIV-221` (finishes) or `Refs LIV-221` (partial / related) |
| No invented links | Do not invent other Linear IDs. Related issues already named on this work: LIV-218, LIV-224, LIV-229, LIV-230 |

If these rules are **not** configured in the agent/session (Claude Code project rules, CLAUDE.md,
Cursor rules, or equivalent), the agent must:

1. **Stop immediately** — do not write or edit application code
2. Tell the human that Linear ↔ GitHub linking is missing or incomplete
3. Refuse to code, commit, update this plan’s phase status as Done, or open a PR until the rules match

Paste or confirm this block is present **before starting to code** (Phase 1+):

```text
Linear ↔ GitHub (required before coding): branch includes liv-221; every commit links LIV-221
(Refs/Fixes); PR title has [LIV-221]; PR body has Fixes/Refs LIV-221; do not invent Linear IDs.
```

---

## Agent handoff protocol (every phase)

**Before writing any code for a phase:** re-check the [Hard gate](#hard-gate--linear--github-rules-claude-code--any-agent) and [Agent rules](#agent-rules-all-agents--cursor-claude-code-other). If Linear commit-linking rules are not configured, stop — do not code. Ask before codebase reads; propose code edits and wait for human OK.

When an agent (Cursor, Claude Code, or other) **finishes a phase**:

1. **Propose** MD updates (phase **Done**, **Current phase**, **Exit notes**); wait for human OK,
   then apply.
2. Run the phase’s verification (Jest scoped as listed, or full `npm test` if unspecified).
3. **Re-fetch** LIV-221 from Linear. **Propose** which still-open checkboxes this phase completed
   per [Linear checkbox map](#linear-checkbox-map); wait for human OK; then flip only those
   `- [ ]` → `- [x]` (preserve all other description text; do not invent boxes). Multi-phase
   items only when this phase is the last required one. If Linear update fails, record that in
   Exit notes and continue.
4. **Commit** all approved phase work **including this markdown update**, using Conventional
   Commits English, scope `bot` when appropriate, and **always** link LIV-221 in the commit
   (see Hard gate — commits are mandatory for Linear, not optional).
5. Do **not** start the next phase in the same commit unless the human explicitly asks.
6. Do **not** open a PR unless the human explicitly asks (then base `main`, title/body per
   Linear rules). Same Linear rules already applied to every commit while coding; the PR only
   adds title/body linking.

Suggested commit shape when closing a phase:

```text
feat(bot): <phase summary> [LIV-221]

Refs LIV-221
```

Use `docs:` if the phase only updated planning/docs. Use `test:` if tests-only. Never omit the
LIV-221 link on commits for this branch.

**Code permission:** Do not write or change production code unless (a) Linear ↔ GitHub rules
are configured for commits as above, and (b) the human explicitly allows implementation for
the current phase after a proposed plan of edits. Docs-only phases still require human OK
before editing this file, and LIV-221-linked commits when committing.

**TDD:** For behavior changes, failing Jest tests first → minimal implementation → refactor
(see repo `.cursor/rules/tdd.mdc` and `CLAUDE.md`). Prefer unit tests under
`wwebjs-bot/src/__tests__/unit/` with mocks (no live WhatsApp).

---

## Decisions (human-validated 2026-12-01)

Findings from the bot repo and `backend_core` were accepted when this plan was requested.
Do not reopen them without asking.

| Topic | Decision |
|---|---|
| Order vs LIV-218 | This issue ships the send contract first (or in parallel). The "blocked by LIV-218" relation was removed on Linear on 2026-12-01; the review and `backend_core/docs/WHATSAPP_OUTBOUND_QUEUE_PLAN.md` both say LIV-221 goes first. Backend queue code is out of scope here. |
| Base branch | `main` |
| Lock, not a queue | One in-process serializer. Callers wait on it. Nothing is persisted as a bot-side queue. Backend owns retry and backoff. The bot does not retry a queue send. |
| What the lock wraps | Install the lock on `client.sendMessage`. `Chat.sendMessage` and `Message.reply` already call it. The lock is **not reentrant**: never hold it while calling `client.sendMessage`, `msg.reply` or `chat.sendMessage`. In `messageHandler.js` (`#link`) and `waGroupReply.js`, wrap **only the `page.evaluate` call** that runs `window.WWebJS.sendMessage`, not the surrounding function, because both fall back to `client.sendMessage`. `src/scripts/send-message.js` and `send-report.js` are other processes and stay outside the lock. |
| Minimum spacing | `WA_SEND_MIN_INTERVAL_MS`, default **1000**. Gap is after a send finishes, before the next send starts. `0` disables the gap and keeps the lock. |
| `request_id` | Optional. Absent: today’s body `{ whatsapp_group_id, message, dry_run? }` and today’s response. Present: queue contract below. LIV-218 will send the row `uuid` as `request_id`. |
| Ledger file | New file, same shape as `issueReminderIdempotency` (path, max entries, load on startup). Do not reuse the reminder file. `pending` in that module is memory-only and is the wrong pattern for “started”. |
| When “started” is written | The handler checks the ledger and writes **started** in one synchronous step, before waiting on the lock, after the not-ready and allowlist checks pass. It then calls the wrapped `client.sendMessage`. So `started` means "accepted for sending; may still be waiting on the lock". Two concurrent POSTs with the same id: the second sees `started` and gets 409. A not-ready send writes nothing. `dry_run` writes nothing. If the `started` write fails, do not send. |
| Replay | `sent` → return the stored message id, do not send. `started` → do not send (HTTP 409 `send_started`; LIV-218 treats that as ambiguous and looks up → `UNCERTAIN`). `failed` (always `send_failed`) → a later POST with the same id is the backend retry and **may send again** (move the row to started first). The bot never clears a `started` row. Validation and allowlist refusals write no row and are re-evaluated on every POST. |
| Lookup route | `GET /internal/send-text/by-request/:requestId`. **HTTP 200** for `not_seen`, `started`, `sent`, and `failed`. Do not use 404 for an unknown id. LIV-218 treats a 404 on this route as “bot predates LIV-221” (lookup unavailable → `UNCERTAIN`). |
| Lookup body | `{ success, request_id, status, message_id, error }`. `status` is `not_seen` \| `started` \| `sent` \| `failed`. |
| How LIV-218 should read lookup | `sent` → `SENT`. `not_seen` → retryable. `started` → `UNCERTAIN` (send may have happened). `failed` → retryable; the only error a row can carry is `send_failed`. Permanent refusals (`validation_error`, `group_not_allowed`) never reach the ledger, so they show as `not_seen` on lookup; the backend learns they are permanent from the POST's 400. |
| HTTP classes on POST (match LIV-218’s table) | 200 accepted, with `message_id` (null only when the library returns no id). 400 / 413 permanent. 503 `bot_not_ready` before any ledger write. 502 `send_failed` retryable, message sanitized. 504 `send_unconfirmed` when the send threw an ambiguous error (see "Ambiguous send errors"); the row stays `started`. 503 `ledger_unavailable` when the ledger cannot be read or written; nothing is sent. 401, 403 and 503 `not_configured` / `not_ready` are config faults where nothing was sent; the contract doc names them so LIV-218 does not read them as ambiguous or as "bot not ready". Anything else (including 409 `send_started`) is ambiguous and is the backend’s cue to look up. |
| Ambiguous send errors | A thrown send is `send_failed` only when the error shows the message did not leave. Puppeteer timeout, `ProtocolError`, target or session closed, and execution-context-destroyed errors are ambiguous: the page may still send. Those leave the row `started` and return 504 `send_unconfirmed`. `protocolTimeout` is 180 s in `index.js`. |
| Ledger durability | Stricter than `issueReminderIdempotency`. Write to a temp file, then rename. A failed write is an error, not a warning. If the file exists but cannot be parsed at startup, keep it aside, alert, and answer request-id sends and lookups with 503 `ledger_unavailable` until an operator fixes it; do not start empty. Eviction at the max removes the oldest `sent` and `failed` rows only, never `started`. |
| Re-queue of a `started` id | Because the bot never clears `started`, LIV-218's "confirmed not sent, re-queue" must send a **new** `request_id`. This needs a matching line in the backend plan. |
| Allowlist enforcement point | The `client.sendMessage` wrapper throws a typed error with code `group_not_allowed`; it never skips silently. Every group HTTP endpoint (send-text, send-document) maps it to 400. The two Puppeteer paths check the allowlist before `page.evaluate`. In-process callers catch and log. |
| Success meaning | Resolved `sendMessage` means WhatsApp Web **accepted the message locally**. Installed `whatsapp-web.js` (`package-lock` `942d236`) defaults `waitUntilMsgSent` to false: it waits for the local chat add (`ack: 0`), not for server or device ack. This bot does not listen to `message_ack`. Do not flip `waitUntilMsgSent` in this issue. |
| Health | Keep today’s `ready` (WhatsApp **and** Core API). Add `lastReadyAt` (ISO time of the latest transition to ready; left in place when `ready` drops) and `sendLockDepth` (in-flight 0 or 1, plus waiters). LIV-218 pauses the queue when `ready` is false, so a Core API outage pauses sends. Document that coupling; do not change `ready` here. `lastReadyAt` is stamped where `finalizeBotReady` calls `setClientReady(true)`. It records the WhatsApp ready transition, not the composite `ready`, which is computed on each `/health` call. |
| Allowlist | `WA_SEND_GROUP_ALLOWLIST`, comma-separated `@g.us` ids. Empty or unset: no restriction (production). When set: refuse every **group** send that is not listed, including bot-originated replies. DMs (`@c.us`, `@lid`) are not filtered. HTTP sends return **400** `group_not_allowed` and write no ledger row. In-process replies are refused by the wrapper (typed error) and logged by the caller. |
| Token | Keep `X-Bot-Internal-Token`. Compare with a timing-safe digest (`sha256` then `timingSafeEqual`) so a length mismatch is not an early content compare. A missing header still returns `missing` before the compare. |
| Errors to the backend | Stable `error` codes. Do not return `err.message`, stacks, or phone numbers in the JSON `message`. Log the raw error on the bot. |
| Library pin | Do not bump `whatsapp-web.js`. The lockfile pin is `942d236`. `CLAUDE.md` still says `b0e8693`; correct that sentence in the docs phase. One number, no second sender, no fallback transport for group messages. The pin lives only in `package-lock.json`: `package.json` has no commit ref and the deploy runs `npm install`. Do not regenerate the lockfile. |
| Rollback | Unset the new env vars and deploy the previous bot. Callers that omit `request_id` keep working. After LIV-218 is live, rolling this bot back makes lookup 404, and LIV-218 then treats timeouts as `UNCERTAIN`. Stop or pause the queue worker before that rollback. |

---

## Context snapshot (2026-12-01)

| Piece | Role today | LIV-221 change |
|---|---|---|
| `client.sendMessage` | All `msg.reply` and `chat.sendMessage` calls end here | Single lock + spacing |
| `messageHandler.js` `#link`, `waGroupReply.js` | `page.evaluate` → `WWebJS.sendMessage`, skips `client.sendMessage` | Explicit `withSendLock` |
| `POST /internal/send-text` | `whatsapp_group_id`, `message`, optional `dry_run`. 200 / 503 `bot_not_ready` / 502 `send_failed` with raw `err.message`. No request id, no ledger | Optional `request_id`, ledger, stable errors |
| `verifyInternalToken` | `provided !== expectedToken` | Timing-safe compare |
| `issueReminderIdempotency` | File written only after success. In-flight set is memory-only | Pattern for the file, not for “started” |
| `GET /health` | `ready`, `whatsappState`, metrics. `ready` includes Core API | Add `lastReadyAt`, `sendLockDepth` |
| `WhatsAppBotOutboundClient.buildTextRequestBody` | No `request_id`. 503 throws; other failures use the `error` field | Must keep working with no `request_id` |
| `index.js` listeners | `message`, `message_create`, `ready`, `disconnected`. No `message_ack` | Unchanged |
| Scripts `send-message.js`, `send-report.js` | Separate Node processes on the same session if someone runs them beside the bot | Out of scope; document the limit |

---

## Phase status

| Phase | Name | Status | Owner / agent | Completed |
|---|---|---|---|---|
| 0 | Preconditions and Linear gate | Done | Cursor, Claude Code | 2026-12-01 |
| 1 | Send lock and minimum spacing | Done | Claude Code | 2026-12-01 |
| 2 | Request id, durable ledger, result classes | Done | Claude Code | 2026-12-01 |
| 3 | Lookup by request id | Done | Claude Code | 2026-12-01 |
| 4 | Health, allowlist, token, sanitized errors | Done | Claude Code | 2026-12-01 |
| 5 | Contract, limits, regression | Done | Claude Code | 2026-12-01 |
| 6 | Staging acceptance evidence | Done with caveats | Claude Code | 2026-12-01 |

Statuses: `Not started` · `In progress` · `Blocked` · `Done`

---

## Phase 0 — Preconditions and Linear gate

**Status:** Done (branch from `origin/main`, this plan file committed, Linear rules in `CLAUDE.md`).

### Scope

- Branch `edjou/liv-221-whatsapp-bot-implement-reliable-queued-message` exists from `main`.
- This plan file exists with Agent rules, Hard gate, handoff, decisions, checkbox map.
- Linear ↔ GitHub linking confirmed for the session before Phase 1+ coding.

### Out of scope

- Application code.

### Verification

- `git branch --show-current` is the Linear branch name. The branch point is `origin/main`.
- Human can review this plan before Phase 1.

### Commit

```text
docs(bot): add LIV-221 reliable queued send plan [LIV-221]

Refs LIV-221
```

### Exit notes

- Branch created 2026-12-01 from `origin/main` at `7ccb1b3` (Merge PR #12, LIV-48).
- The checkout had been `edjou/liv-48-whatsapp-bot-auto-create-high-confidence-ai`. Working tree was clean. Upstream was unset so this branch does not track `origin/main`.
- No application code in this phase. The human approved starting Phase 1 on 2026-12-01.
- Review 2026-12-01: this plan file was ignored by `wwebjs-bot/.gitignore` (`*.md` with a whitelist). It is now whitelisted and committed with the `.gitignore` change. `docs/WHATSAPP_SEND_CONTRACT.md` needs the same whitelist line in Phase 5.
- Review 2026-12-01: the Linear ↔ GitHub block was missing from `CLAUDE.md` and `.cursor/rules/`. It is now in `CLAUDE.md`, committed with this phase.

---

## Phase 1 — Send lock and minimum spacing

**Status:** Done  
**Goal:** Backend-requested sends and bot-originated replies never overlap, and they respect the minimum gap.

### Scope (TDD)

- `src/lib/waSendLock.js`: one serializer for the process. `withSendLock(fn)` runs `fn` only after the previous holder finishes and the spacing gap has elapsed. Expose depth (in-flight + waiters) for Phase 4.
- `WA_SEND_MIN_INTERVAL_MS`, default 1000. Document in `.envexample`.
- Wrap `client.sendMessage` once at startup (`index.js`) so `msg.reply` and `chat.sendMessage` are covered.
- Wrap only the `page.evaluate` send in `messageHandler.js` (`#link`) and `waGroupReply.js`. The lock is not reentrant, and both functions fall back to `client.sendMessage`.
- Unit tests: two overlapping calls run one after the other; the second starts at least `WA_SEND_MIN_INTERVAL_MS` after the first settles; a thrown send still releases the lock; depth rises while a caller waits; a Puppeteer send that fails and falls back to `client.sendMessage` completes without deadlock.

### Out of scope

- Ledger, `request_id`, lookup, allowlist, health fields.
- `src/scripts/*` (other processes).
- Changing `waitUntilMsgSent`.

### Verification

```bash
cd wwebjs-bot
npx jest src/__tests__/unit/waSendLock.test.js
npx jest src/__tests__/unit/waGroupReply.test.js src/__tests__/unit/messageHandler.test.js
```

### Commit

```text
feat(bot): serialize WhatsApp sends with a minimum gap [LIV-221]

Refs LIV-221
```

### Exit notes

- Done 2026-12-01. `src/lib/waSendLock.js`: `withSendLock`, `getSendLockDepth`, `getMinIntervalMs`, `installSendLock` (wraps `client.sendMessage` once; a second install is a no-op).
- `index.js` installs the lock right after the client is created. `messageHandler.js` (`#link` Method 2) and `waGroupReply.js` wrap only their `page.evaluate` send.
- Behaviour change: with the default 1000 ms, every bot message waits at least one second after the previous send settled.
- `src/__tests__/setEnv.js` sets `WA_SEND_MIN_INTERVAL_MS=0` so the gap does not slow the unit suite; `waSendLock.test.js` sets its own interval with fake timers.
- The install call in `index.js` is not unit-tested (the file starts a real client); it is first exercised in Phase 6.
- Verification: the three scoped Jest files pass; full `npm test` 724 passed, 23 skipped, 0 failed.
- Linear: requirement "Send lock" ticked. Acceptance "sends never overlap" stays open until Phase 6.

---

## Phase 2 — Request id, durable ledger, result classes

**Status:** Done  
**Goal:** A queue send records `started` before `sendMessage`, returns a class the backend already understands, and a replay of a sent id does not send again. The same id survives a process restart.

### Scope (TDD)

- `src/lib/sendTextLedger.js`. File `WA_SEND_LEDGER_FILE` (default `data/send-text-ledger.json`), `WA_SEND_LEDGER_MAX_ENTRIES` (default 5000). Persist `started` before the send. Persist `sent` with `message_id` after. Persist `failed` + `send_failed` when `sendMessage` throws an error that is not ambiguous. Load the file on startup. Atomic write (temp file + rename). A failed `started` write → 503 `ledger_unavailable`, no send. An unparsable file → fail closed (503 `ledger_unavailable`), do not start empty. Eviction never removes a `started` row.
- `validateSendTextBody`: accept optional `request_id` (non-empty string, length cap). Omit it and behavior matches today, including `dry_run`.
- `POST /internal/send-text` when `request_id` is present:
  - Not ready → 503 `bot_not_ready`, no ledger write.
  - `dry_run` → 200, no ledger write.
  - `sent` → 200, stored `message_id`, `replayed: true`, no send.
  - `started` → 409 `send_started`, no send.
  - `failed` + `send_failed` → allow the backend retry: rewrite `started`, then send.
  - First sight → check and write `started` synchronously, call the wrapped `client.sendMessage`, then `sent`, `failed`, or leave `started` on an ambiguous error (504 `send_unconfirmed`).
- Do not retry inside the handler.
- Tests: double POST of a sent id → one `sendMessage`, same id both times; new ledger instance reading the same file still returns that id; crash simulated after `started` and before `sent` reloads as `started`; not-ready writes nothing; legacy body without `request_id` still 200 and does not touch the ledger. Existing `botHealthServer` send-text tests stay green. Also: two concurrent POSTs with one id → one send, the second gets 409; a failed `started` write → no send; a timeout-type error leaves the row `started`; eviction never drops a `started` row; an unparsable file → 503.

### Out of scope

- Lookup route (Phase 3).
- Allowlist, token compare, error sanitizing (Phase 4), except that new error codes used here (`send_started`, `send_unconfirmed`, `ledger_unavailable`) are stable strings.
- Issue-reminder idempotency behavior.

### Verification

```bash
cd wwebjs-bot
npx jest src/__tests__/unit/sendTextLedger.test.js
npx jest src/__tests__/unit/botHealthServer.test.js src/__tests__/unit/botOutboundDocument.test.js
```

### Commit

```text
feat(bot): record queue send results by request id [LIV-221]

Refs LIV-221
```

### Exit notes

- Done 2026-12-01. `src/lib/sendTextLedger.js`: `createSendTextLedger`, `getDefaultLedger`, `ledgerConfig`, `LedgerUnavailableError`. `begin()` is the synchronous check + `started` write; `markSent` / `markFailed` record the outcome and never throw.
- `request_id` is optional in `validateSendTextBody`: 1 to 128 characters of letters, digits, `.`, `_`, `:`, `-` (URL-safe for the Phase 3 lookup path; a UUID passes).
- `POST /internal/send-text` with `request_id`: 200 (`replayed: false` / `true`), 409 `send_started`, 502 `send_failed`, 504 `send_unconfirmed`, 503 `ledger_unavailable`, 503 `bot_not_ready`. The legacy body is unchanged and never touches the ledger.
- `isAmbiguousSendError` (in `botOutboundDocument.js`) matches Puppeteer error names and phrases (timed out, target/session closed, protocol error, context destroyed, frame detached). Anything else is `send_failed`. Confirm against real bot errors in Phase 6.
- Unparsable ledger file: left in place untouched (not renamed, so a restart cannot start empty); the ledger is unavailable until an operator repairs or removes it. `index.js` sends a webhook alert at startup in that case.
- Request-id responses use fixed messages. The legacy path still echoes `err.message` until Phase 4.
- The wiring in `index.js` is not unit-tested; first exercised in Phase 6.
- Verification: the scoped Jest files pass; full `npm test` 764 passed, 23 skipped, 0 failed.
- Linear: requirements "request_id", "Durable send ledger" and "No retries inside the bot" ticked. "Classify results" stays open until Phase 3.

---

## Phase 3 — Lookup by request id

**Status:** Done  
**Goal:** The backend can recover a result after a timeout or a kill. Unknown ids are `not_seen`, never an HTTP 404.

### Scope (TDD)

- `GET /internal/send-text/by-request/:requestId` on the health server. Same token gate as send-text.
- 200 body: `status` `not_seen` | `started` | `sent` | `failed`, plus `message_id` and `error` when those exist.
- Unknown id → 200 `not_seen`. Missing or bad token stays 401 / 503 as today.
- Lookup returns 503 `ledger_unavailable` when the ledger failed to load.
- Tests for each status, including a ledger reloaded from disk (`started` after a simulated kill). Nginx: the existing `location /internal/send-text` in `deploy/nginx-bot-health.conf.example` is a prefix match and already proxies this route; add an explicit location only for clarity.

### Out of scope

- Changing POST classification from Phase 2.
- Backend client code (LIV-218).

### Verification

```bash
cd wwebjs-bot
npx jest src/__tests__/unit/botHealthServer.test.js src/__tests__/unit/sendTextLedger.test.js
```

### Commit

```text
feat(bot): look up a queue send by request id [LIV-221]

Refs LIV-221
```

### Exit notes

- Done 2026-12-01. `GET /internal/send-text/by-request/:requestId` in `botHealthServer.js`. 200 for `not_seen`, `started`, `sent`, `failed`; 401 / 503 `not_configured` on the token; 400 `validation_error` for a missing or invalid id; 503 `ledger_unavailable`; 405 `method_not_allowed` for non-GET (added so other methods do not return a 404, which LIV-218 reads as "old bot").
- Token-only gate: the lookup does not check `BOT_OUTBOUND_ENABLED` and does not need WhatsApp to be ready, so results can be recovered while the bot is disconnected or sending is disabled.
- Read-only: a lookup never writes the ledger file.
- Nginx: comment added to `deploy/nginx-bot-health.conf.example`; the existing `/internal/send-text` prefix location already proxies the route.
- Verification: the scoped Jest files pass; full `npm test` 780 passed, 23 skipped, 0 failed.
- Linear: requirements "Lookup endpoint" and "Classify results" ticked. Caveat on "Classify results": the permanent class is the 400 `validation_error` today; the 400 `group_not_allowed` arrives in Phase 4.

---

## Phase 4 — Health, allowlist, token, sanitized errors

**Status:** Done  
**Goal:** The backend can pause and resume from `/health`. A non-production allowlist cannot send to a stranger group. Token compare is timing-safe. Error bodies do not leak exception text.

### Scope (TDD)

- `/health` adds `lastReadyAt` and `sendLockDepth`. Stamp `lastReadyAt` when `ready` becomes true. Do not change the meaning of `ready`.
- `WA_SEND_GROUP_ALLOWLIST`. When set, group sends off the list are refused before a ledger write. HTTP → 400 `group_not_allowed`. The `client.sendMessage` wrapper throws `group_not_allowed`; in-process callers catch and log; send-document also returns 400. The two Puppeteer paths check the allowlist before `page.evaluate`. DMs unchanged. Empty list → no restriction.
- `verifyInternalToken` uses a sha256 digest and `crypto.timingSafeEqual`.
- Send endpoints return a fixed `message` for failures. `error` codes stay the ones LIV-218 already branches on (`bot_not_ready`, `send_failed`, `validation_error`) plus `group_not_allowed`, `send_started`, `send_unconfirmed` and `ledger_unavailable`.
- `.envexample` entries for the three new variables.
- Tests: health fields; allowlist refuses a group and allows a listed group and a DM; wrong token still 401; a thrown send does not echo `err.message` in the JSON body; send-document to an unlisted group returns 400, not 200; an unlisted group is refused on both Puppeteer paths. Disconnect path: not-ready returns 503 and the ledger has no `started` row.

### Out of scope

- Changing Core API’s contribution to `ready`.
- A second WhatsApp number or a fallback transport.

### Verification

```bash
cd wwebjs-bot
npx jest src/__tests__/unit/botHealthServer.test.js src/__tests__/unit/botOutboundDocument.test.js
npx jest src/__tests__/unit/waSendLock.test.js
```

### Commit

```text
feat(bot): expose send lock health and a group allowlist [LIV-221]

Refs LIV-221
```

### Exit notes

- Done 2026-12-01. `/health` returns `lastReadyAt` (stamped in `botRuntimeState.setClientReady` on the not-ready → ready transition only; kept when ready drops) and `sendLockDepth`.
- `src/lib/waSendAllowlist.js` reads `WA_SEND_GROUP_ALLOWLIST`. Enforced in the `client.sendMessage` wrapper (typed `GroupNotAllowedError`), in `send-text` and `send-document` (400 `group_not_allowed`, no ledger row), and before the Puppeteer sends in `waGroupReply.js` and `messageHandler.js` (`#link`). DMs are never filtered. A dry run to an unlisted group is also refused with 400.
- Human decision 2026-12-01: the allowlist stays in the code but is left **unset in every environment** (dev, staging, production behave the same). It only filters outgoing sends; incoming messages are still read and orders still created.
- `verifyInternalToken` compares sha256 digests with `crypto.timingSafeEqual`.
- All five send endpoints return a fixed `message` on 502 and 500; the raw error is logged on the bot. One kept case: error code `not_on_whatsapp` returns "Phone number is not registered on WhatsApp" without the number. The backend passes the bot's `message` through to users, so failed-send text becomes generic.
- One existing assertion changed: the send-text 502 test used to expect the raw error text in the body; it now expects the fixed message. No other existing test was altered.
- Not sanitized: the four AI endpoints still echo `err.message` on a 500 (out of scope: send endpoints only).
- One unexplained failure, not reproduced: on the first full run after the change, an existing issue-reminder dry-run test failed and the health suite took 27 s. Nine reruns passed. Watch in CI.
- If the allowlist is ever set, the format-reminder call site in `deliveryHandler.js` fires a webhook alert when its reply is refused (possible alert noise).
- Verification: the scoped Jest files pass; full `npm test` 818 passed, 23 skipped, 0 failed.
- Linear: requirements "Health", "Non-production group allowlist" and "timing-safe token; sanitize errors" ticked.

---

## Phase 5 — Contract, limits, regression

**Status:** Done  
**Goal:** Operators and LIV-218 can read the contract, the pin, and the rollback. The full unit suite still passes.

### Scope

- `wwebjs-bot/docs/WHATSAPP_SEND_CONTRACT.md`: request and lookup shapes, the HTTP table, success = local accept, lock vs queue, allowlist, env vars, library pin `942d236`, single number, no group-message fallback, scripts outside the lock, `ready` includes Core API, rollback order (pause LIV-218 worker, then roll the bot back), the 401 / 403 / 503 config faults, `send_unconfirmed`, `ledger_unavailable`, and the new `request_id` on re-queue.
- Short pointer from `docs/OPS_RUNBOOK.md` (send-text section) to that contract. Rewrite the `CLAUDE.md` pin section: commit `942d236`, lockfile-only pin, and remove the stale `2.2413.51-beta` claim (`index.js` uses a local web-version cache with no pinned version).
- Run the full unit suite. Fix regressions in legacy send-text, send-document, issue reminders, and handler tests. Do not weaken tests to go green.

### Out of scope

- Staging execution (Phase 6).
- Backend queue implementation.

### Verification

```bash
cd wwebjs-bot
npm test
```

### Commit

```text
docs(bot): publish the queued send contract [LIV-221]

Refs LIV-221
```

### Exit notes

- Done 2026-12-01. `docs/WHATSAPP_SEND_CONTRACT.md` published and whitelisted in `.gitignore`. `docs/OPS_RUNBOOK.md` lists the lookup route and points to the contract. `CLAUDE.md` pin section rewritten (commit `942d236`, lockfile-only, stale `2.2413.51-beta` claim removed), three new lib modules listed, contract linked.
- No application code changed in this phase.
- Two parts of the contract are reasoned from the code, not tested on a server: the ledger recovery procedure, and the pin wording (the old "newer builds fail to inject Store" claim could not be verified, so the text only says not to bump without a retest).
- Verification: full `npm test` 818 passed, 23 skipped, 0 failed.
- Linear: requirements "Confirm what success means" and "Document the limitation" ticked; acceptance "Legacy send-text, send-document, issue reminders and existing tests still pass" ticked. The release-gate box (tests, code review, security checks) stays open until the human confirms review and security checks.

---

## Phase 6 — Staging acceptance evidence

**Status:** Done with caveats  
**Goal:** Run the acceptance checks on an isolated test account and test groups. No production deploy.

### Scope (when a bot process and test groups exist)

Record evidence in this phase’s Exit notes:

- Overlapping backend send and a bot reply: no overlap, gap respected.
- Same `request_id` twice: one WhatsApp message, same message id, including after a process restart.
- Kill after send and before the `sent` write: lookup is `started`, not `not_seen`.
- Disconnect: 503 and no `started` row. Reconnect: sends resume.
- Allowlist on: a group that is not listed is refused.
- Legacy send-text body, send-document, and an issue reminder still succeed against the test account.

Use test groups only. Do not point this at a merchant group.

### Out of scope

- Production rollout. Integrated QA approval stays with LIV-230.

### Verification

- Evidence notes in Exit notes (commands, ids, timestamps). No production host.

### Commit

```text
docs(bot): record LIV-221 staging send evidence [LIV-221]

Refs LIV-221
```

### Exit notes

Run on 2026-12-01 (UTC) against a local bot (`CLIENT_ID=livsight-local`, Core API on `localhost:4040`), group `120363424985037911@g.us`. All test messages start with `[TEST LIV-221]`.

| Check | Result | Evidence | Caveat |
|---|---|---|---|
| Overlap and gap | Pass (backend sends) | 19:39:55: ids `phase6-193955-ov0/ov1/ov2` fired together; responses at +0.07 s, +1.09 s, +2.11 s; `/health` `sendLockDepth: 2` during, 0 after | No bot-originated reply was mixed into the burst |
| Same id twice, survives restart | Pass | 19:37:26: `phase6-193726-twice` POSTed twice → 200 `replayed: false`, then 200 `replayed: true`; human confirmed one message in the group. 19:42:17, after a bot restart: 200 `replayed: true`, no new message | `message_id` was `null` every time |
| Kill, lookup is `started` | Pass | 19:43:21: `phase6-194321-kill-a` sent, `phase6-194321-kill-b` recorded `started`, bot killed with SIGKILL. 19:43:55 after restart: lookup B `started`; re-POST B → 409 `send_started`, no send | The kill landed while B waited on the lock, not in the instant after a send |
| Not ready records nothing; resume | Pass (not-ready) | 20:10:58, Core API stopped: `/health` 503; `phase6-201058-notready` → 503 `bot_not_ready`; lookup `not_seen`; no ledger row. 20:28:16, Core API back and bot restarted: same id → 200 `replayed: false` | Not-ready came from Core API, not a WhatsApp disconnect. Resume was after a restart (see breaker finding) |
| Allowlist refuses an unlisted group | Pass | 19:43:55, bot started with `WA_SEND_GROUP_ALLOWLIST=120363424985037911@g.us`: send to `120363000000000000@g.us` → 400 `group_not_allowed`, lookup `not_seen`; send to the listed group → 200. Allowlist unset again afterwards | — |
| Legacy send-text | Pass | 19:39:53 and 20:41:36: 200 without `request_id`, ledger untouched | — |
| send-document | Pass after fix | 19:40: 502 on this branch and on `main` (WhatsApp Web error "Data passed to getter must include an id property"). 20:41:28 with `waMediaSendPatch`: 200; human confirmed the PDF arrived | Pre-existing library bug, fixed in a separate commit |
| Issue reminder | Not run | — | No phone number supplied |
| Non-sending checks | Pass | 19:33–19:34: lookup unknown id → 200 `not_seen`; wrong token → 401; malformed id → 400; dry run with `request_id` → 200 and lookup still `not_seen` | — |

Findings:

- **No message ids.** Every successful send returned `message_id: null` on this account. Recorded in the contract.
- **15-minute pause after a Core API outage.** The Core API circuit breaker kept `ready` false after Core API was back; a restart cleared it. Existing behaviour; recorded in the contract.
- **Media sends were broken on the pinned library.** Fixed by `src/lib/waMediaSendPatch.js` (runtime page patch, removable once upstream ships the fix). `send-document-dm` uses the same path but was not tested live.
- **A forced kill leaves Chromium and `Singleton*` lock files**, which block the next start. Recovery steps are in the contract.
- **Misleading 503 text:** "WhatsApp client is not ready" is returned when Core API is the cause. Not changed.
- **`ready` before `lastReadyAt`:** for a few seconds after start `ready` was true while `lastReadyAt` was still null.
- **Not an isolated test account.** The account receives personal status updates. The Linear release gate asks for an isolated test account, so this run may not count as final staging evidence for LIV-230.
- **Operational slip during the run:** the agent's own background bot and the human's terminal bot briefly competed for the same session ("The browser is already running"). Resolved by stopping the agent's copy.

Linear: acceptance "Same request ID twice", "Kill between send and record" and "Allowlist" ticked. "Sends never overlap" and "Disconnect" left open because of the caveats above. Both release-gate boxes left open.

---

## Linear checkbox map

Map of LIV-221 description checkboxes. Phases follow these boxes. On phase Done:
re-fetch Linear → propose flips → human OK → update Linear (not only this file).

### Requirements

| Linear checkbox (summary) | Phase(s) | Check on Linear when |
|---|---|---|
| Send lock on every `client.sendMessage` and `msg.reply`, configurable spacing. A lock, not a second queue | 1 | Phase 1 Done |
| `request_id` required for queue sends; current payload still works | 2 | Phase 2 Done |
| Durable ledger: started before send, message id after, replay does not send again | 2 | Phase 2 Done |
| Lookup: not seen, started, sent + message id, failed + error code | 3 | Phase 3 Done |
| Classify confirmed success, transient, permanent, not ready; return message id | 2, 3 | Phase 3 Done (last). POST classes land in Phase 2; lookup completes the set |
| Confirm what success means (`sendMessage` vs server ack) and document it | 5 | Phase 5 Done. The finding is already in Decisions; the contract doc publishes it |
| `/health`: last ready time and send lock depth | 4 | Phase 4 Done |
| Non-production group allowlist refuses unlisted groups | 4 | Phase 4 Done |
| No retries inside the bot for queue sends | 2 | Phase 2 Done |
| Timing-safe token compare; sanitize errors returned to the backend | 4 | Phase 4 Done |
| Document the pin, single number, no group-message fallback | 5 | Phase 5 Done |

### Acceptance / staging

| Linear checkbox (summary) | Phase(s) | Check on Linear when |
|---|---|---|
| Overlapping backend sends and bot replies never overlap and keep the gap | 1, 6 | Phase 6 Done (last). Phase 1 proves it with mocks; the live fire is staging |
| Same request id twice: one message, same id, survives restart | 2, 6 | Phase 6 Done (last). Phase 2 proves it with the ledger file |
| Kill between send and record: lookup is started, never not seen | 3, 6 | Phase 6 Done (last). Phase 3 proves it with a reloaded file |
| Disconnect returns not-ready and records nothing; reconnect resumes | 4, 6 | Phase 6 Done (last). Phase 4 proves not-ready with mocks |
| Allowlist refuses a group that is not listed | 4, 6 | Phase 6 Done (last) |
| Legacy send-text, send-document, issue reminders, and existing tests still pass | 5 | Phase 5 Done (`npm test`) |

### Shared release gate

| Linear checkbox (summary) | Phase(s) | Check on Linear when |
|---|---|---|
| Unit, integration, and regression tests pass; code review and security checks complete | 5 | Leave open at Phase 5. Tick only after `npm test` is green **and** the human confirms review and security checks |
| Staging evidence on an isolated test account and groups. No production until QA approval | 6 | Phase 6 Done. QA approval itself stays on LIV-230; do not tick a production box |

---

## Acceptance criteria checklist (local mirror)

- [x] Sends through the lock never overlap and respect `WA_SEND_MIN_INTERVAL_MS` (unit; live check in Phase 6)
- [x] Same `request_id` returns one message id and does not send twice, including after reload (unit; live check in Phase 6)
- [x] Lookup after a kill between send and record is `started` (unit, reloaded file; live check in Phase 6)
- [x] Not ready is 503 and writes no `started` row (unit; live check in Phase 6)
- [x] Allowlist refuses an unlisted group (unit; one live check in Phase 6, then unset)
- [x] Legacy send-text, send-document, and issue reminders still pass
- [x] Contract doc states local-accept success, the pin, and rollback
- [x] A `started` row is never evicted and a failed ledger write never sends
- [x] Staging evidence recorded on test groups only (local run; account not isolated — see Phase 6 exit notes)

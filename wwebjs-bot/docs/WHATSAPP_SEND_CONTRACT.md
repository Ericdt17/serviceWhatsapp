# WhatsApp bot — queued send contract

How the backend queue ([LIV-218](https://linear.app/livsight-sarl/issue/LIV-218/backend-implement-centralized-whatsapp-message-queue))
drives the bot's text sender, and what operators need to run it. Implemented in
[LIV-221](https://linear.app/livsight-sarl/issue/LIV-221/whatsapp-bot-implement-reliable-queued-message-sending).

All routes are on the bot's health server (`BOT_HEALTH_PORT`, default `3099`). Every
`/internal/*` route needs the header `X-Bot-Internal-Token`, equal to `BOT_INTERNAL_TOKEN`.

---

## What "sent" means

A successful send means **WhatsApp Web accepted the message locally**. It does not mean
the WhatsApp server received it, or that anyone's phone got it.

The pinned `whatsapp-web.js` resolves `sendMessage` once the message is added to the local
chat (`waitUntilMsgSent` defaults to false). The bot does not listen to `message_ack`. So
the backend's `SENT` state means "accepted by the bot". Never show it as delivered or read.

---

## Send a message

`POST /internal/send-text`

```json
{
  "whatsapp_group_id": "120363000000000001@g.us",
  "message": "Text to send",
  "request_id": "3f2b8c1e-9d4a-4b7e-8f21-0a1b2c3d4e5f",
  "dry_run": false
}
```

| Field | Rule |
|---|---|
| `whatsapp_group_id` | Required. Must end with `@g.us`. |
| `message` | Required. At most 4000 characters. |
| `request_id` | Optional. 1 to 128 characters: letters, digits, `.` `_` `:` `-`. A UUID fits. |
| `dry_run` | Optional. `true` validates only: nothing is sent, nothing is recorded. |

**With `request_id`** the send is a queue send: the bot records it and the result can be
looked up later. **Without it** the route behaves as it always did, and nothing is recorded.

### Responses to a queue send

| HTTP | `error` | Meaning | What the backend does |
|---|---|---|---|
| 200 | — | Accepted. Body has `message_id`, `request_id`, `replayed`. | `SENT` |
| 400 | `validation_error` | Bad payload. | `FAILED` (permanent) |
| 400 | `group_not_allowed` | Group is off the allowlist (only if one is set). | `FAILED` (permanent) |
| 413 | `payload_too_large` | Body over 64 KB. | `FAILED` (permanent) |
| 502 | `send_failed` | WhatsApp did not accept the message. | Retry later, same `request_id` |
| 503 | `bot_not_ready` | WhatsApp or Core API is down. Nothing recorded. | Pause, no attempt used |
| 503 | `ledger_unavailable` | The bot cannot read or write its ledger. Nothing sent. | Pause, no attempt used |
| 503 | `not_configured` / `not_ready` | Bot has no token, or no send handler. Nothing sent. | Pause, no attempt used |
| 401 | `unauthorized` | Wrong or missing token. Nothing sent. | Pause with reason "bot rejected the token" |
| 403 | `forbidden` | `BOT_OUTBOUND_ENABLED=false` on the bot. Nothing sent. | Pause with reason "outbound disabled" |
| 409 | `send_started` | This id was already started and has no recorded outcome. | Look up by id |
| 504 | `send_unconfirmed` | The send timed out or the page was lost. It may have gone. | Look up by id |
| timeout / other | — | Unknown. | Look up by id |

`message_id` can be `null` on success. On the account used for the 2026-12-01 test run
**every** successful send returned `message_id: null`, although the messages reached the
group: the pinned library did not hand back the id. Do not treat a `null` id as a failure,
and do not rely on having a WhatsApp message id to store. The no-duplicate guarantee does
not depend on it; it rests on the `request_id`.

Success body:

```json
{
  "success": true,
  "sent": true,
  "whatsapp_group_id": "120363000000000001@g.us",
  "message_id": "true_120363000000000001@g.us_3EB0...",
  "request_id": "3f2b8c1e-9d4a-4b7e-8f21-0a1b2c3d4e5f",
  "replayed": false
}
```

Error bodies are `{ "success": false, "error": "<code>", "message": "<fixed text>" }`, plus
`request_id` on a queue send. `message` is a fixed sentence. The bot never returns the raw
exception text, a stack trace or a phone number; those are in the bot's log. Branch on
`error`, not on `message`.

### What the bot does with a `request_id`

| The bot has this id as | Result of a new POST |
|---|---|
| never seen | Records `started`, sends, then records `sent` or `failed`. |
| `sent` | Returns the stored `message_id` with `replayed: true`. **Does not send again.** |
| `started` | 409 `send_started`. Does not send. |
| `failed` | This is the backend's retry: records `started` again and sends. |

Rules that follow from this:

- **Same id, same message.** Sending a `sent` id again is always safe.
- **The bot never retries.** One POST is at most one send. Retry and backoff belong to the
  backend.
- **The bot never clears a `started` id.** If an admin resolves an uncertain message as
  "not sent, re-queue", the backend must send it under a **new** `request_id`.
- **`started` is written before the bot waits for its send lock**, so `started` can also
  mean "accepted, still waiting its turn".

---

## Look up a send

`GET /internal/send-text/by-request/<request_id>`

Always **HTTP 200** for a valid id, known or not:

```json
{
  "success": true,
  "request_id": "3f2b8c1e-9d4a-4b7e-8f21-0a1b2c3d4e5f",
  "status": "sent",
  "message_id": "true_120363000000000001@g.us_3EB0...",
  "error": null
}
```

| `status` | Meaning | What the backend does |
|---|---|---|
| `not_seen` | The bot has no record of this id. Nothing was sent. | Retryable |
| `started` | The send began; the outcome was not recorded (crash, timeout, or still in flight). | `UNCERTAIN` |
| `sent` | Accepted. `message_id` is set (or `null` if the library gave none). | `SENT` |
| `failed` | WhatsApp did not accept it. `error` is always `send_failed`. | Retryable |

Other responses:

| HTTP | `error` | Meaning |
|---|---|---|
| 400 | `validation_error` | The id in the path is missing or malformed. |
| 401 | `unauthorized` | Wrong or missing token. |
| 503 | `not_configured` | The bot has no token configured. |
| 503 | `ledger_unavailable` | The ledger cannot be read. Treat as "lookup unavailable". |
| 405 | `method_not_allowed` | Not a GET. |
| **404** | — | **This bot is older than LIV-221 and has no lookup route.** |

Notes:

- An unknown id is `not_seen`, never 404. A 404 only ever means "old bot".
- A permanent refusal (`validation_error`, `group_not_allowed`) is never recorded, so it
  shows as `not_seen` on lookup. The backend knows it is permanent from the POST's 400.
- The lookup works while WhatsApp is disconnected and while `BOT_OUTBOUND_ENABLED=false`.
  It only needs the token.
- The lookup never writes anything.

---

## Health

`GET /health` (no token). HTTP 200 when `ready` is true, 503 otherwise.

| Field | Meaning |
|---|---|
| `ready` | WhatsApp is connected **and** Core API is reachable. |
| `whatsappState` | Raw WhatsApp state, e.g. `CONNECTED`. |
| `lastReadyAt` | ISO time WhatsApp last became ready. Kept when `ready` drops. `null` if never ready since the process started. |
| `sendLockDepth` | Sends in flight (0 or 1) plus sends waiting for the lock. |
| `pageReachable` | `false` when the bot cannot reach its WhatsApp page (state read failed or did not answer in 5 s). `ready` is then `false` too. |

**`ready` includes Core API.** The backend pauses the queue when `ready` is false, so a
Core API outage pauses WhatsApp sends even though WhatsApp itself is fine. This is the
existing meaning of `ready` and was not changed.

**`ready` needs the page to answer.** The bot drives WhatsApp Web through a browser. The
link between the bot and that browser can close while WhatsApp itself stays connected; the
bot then cannot send, and WhatsApp emits no disconnect event. Since 2026-12-02 the bot
reports `ready: false` and `pageReachable: false` in that state, send routes answer 503
`bot_not_ready` without recording anything, and the bot exits after
`BOT_EXIT_ON_FATAL_DELAY_MS` so its process manager starts a clean one (unless
`BOT_EXIT_ON_FATAL_DISCONNECT=false`, in which case it stays up and not ready). Before that
fix it kept reporting ready while every send failed with `send_unconfirmed`.

`lastReadyAt` tracks WhatsApp only. If it moved since the backend last looked, the bot
reconnected or restarted in between. Just after a start, `ready` can be true for a few
seconds while `lastReadyAt` is still `null`.

**After a Core API outage, `ready` can stay false for up to 15 minutes.** While Core API
is down the bot's circuit breaker opens (5 failures in a row), and it stays open for its
cooldown (15 minutes by default) even if Core API comes back sooner. Sends return 503
`bot_not_ready` for that whole time. Restarting the bot clears the breaker at once.

---

## Send lock: a lock, not a queue

Every send in the bot process goes through one lock: backend sends, order confirmations,
format reminders, `#link` replies, staff commands, issue reminders, PDFs.

- One send at a time.
- Each send starts at least `WA_SEND_MIN_INTERVAL_MS` after the previous one finished.
- Nothing is stored. Callers simply wait. If the bot restarts, waiting sends are gone; the
  backend's queue is the only durable queue.

Because the lock is shared, a backend send can wait behind the bot's own replies. Allow for
that in the backend's HTTP timeout.

**Outside the lock:** `src/scripts/send-message.js` and `src/scripts/send-report.js` are
separate processes. If someone runs them next to the bot on the same WhatsApp session, they
are not serialized with it. Do not run them while the bot is sending.

---

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `WA_SEND_MIN_INTERVAL_MS` | `1000` | Gap between sends, in ms. `0` removes the gap and keeps the lock. |
| `WA_SEND_LEDGER_FILE` | `data/send-text-ledger.json` | Where queue sends are recorded. |
| `WA_SEND_LEDGER_MAX_ENTRIES` | `5000` | Oldest `sent` and `failed` rows are dropped above this. `started` rows are never dropped. |
| `WA_SEND_GROUP_ALLOWLIST` | unset | Comma-separated `@g.us` ids. Unset means no restriction. |
| `BOT_INTERNAL_TOKEN` | — | Shared secret for `/internal/*`. Compared in constant time. |
| `BOT_OUTBOUND_ENABLED` | `true` | `false` makes every send route answer 403. |

### Group allowlist

**Decision (2026-12-01): left unset in every environment.** Dev, staging and production
behave the same.

If it is ever set: a send to a group that is not listed is refused. The backend gets 400
`group_not_allowed`; the bot's own replies to that group are skipped and logged. Direct
messages are never filtered. It only affects outgoing messages: the bot still reads
messages from every group and still creates orders.

### The ledger file

- Written before each queue send (`started`) and after (`sent` or `failed`), atomically.
- It lives in `data/`, which is not in git and survives a deploy.
- **If the file exists but cannot be parsed, the bot refuses queue sends and lookups with
  503 `ledger_unavailable`**, and at startup sends an alert to `BOT_ALERT_WEBHOOK_URL` if
  one is set. It does not start with an
  empty ledger, because that would let the backend resend everything.
- To recover: stop or pause the backend queue worker, repair the JSON, or move the file
  away if you accept that the bot forgets past request ids. Then restart the bot. After
  moving it away, every old id is `not_seen`, so check the backend has no rows waiting on a
  lookup before you do it.

---

## Limits

- **Unofficial library.** The bot drives WhatsApp Web through `whatsapp-web.js`. WhatsApp
  can change its web client at any time and break it.
- **Pinned version.** `whatsapp-web.js` is pinned to commit `942d236` (v1.34.7). The pin
  lives only in `package-lock.json`: `package.json` has no commit ref and the deploy runs
  `npm install`. Do not bump the library and do not regenerate the lockfile without a full
  retest on a test account.
- **One number.** There is a single WhatsApp account. If it is banned, logged out or
  disconnected, nothing is sent until it is back.
- **No fallback for group messages.** There is no second sender and no other transport. A
  group message that cannot go through this bot does not go at all.
- **Local acceptance only.** See "What 'sent' means".
- **Media sends rely on a runtime patch.** PDF and image sends fail on the pinned library
  against current WhatsApp Web. `src/lib/waMediaSendPatch.js` works around it in the page
  before each media send. Remove it once the pinned library includes the upstream fix.
- **A forced kill leaves the browser behind.** After `kill -9` or a hard crash, the bot's
  Chromium processes and the `Singleton*` lock files in
  `.wwebjs_auth/session-<CLIENT_ID>/` remain, and the next start fails with "The browser is
  already running". Kill those Chromium processes and delete the `Singleton*` files, then
  start the bot. A normal stop cleans up by itself. Never run two bots on one session.
- **Do not run the bot on a machine that sleeps its display.** On macOS, headless Chrome
  closes its debugging connection each time the display turns off (observed six times out
  of six on 2026-12-02, to the second). The bot then loses its page as described under
  Health. Locally, keep the display awake while the bot runs (`caffeinate -d`). A server
  without a display does not have this trigger.
- **Timeout detection is by error text.** The bot recognises Puppeteer timeout and
  lost-page errors by name and wording to return `send_unconfirmed`. An ambiguous error it
  does not recognise is reported as `send_failed`, which the backend retries. Review after
  the first staging run.

---

## Rollback

Callers that send no `request_id` keep working on both the old and the new bot, so the bot
can be rolled back on its own **before** the backend queue is live.

Once the backend queue (LIV-218) is live, an older bot has no lookup route: every lookup
returns 404 and every timeout becomes `UNCERTAIN` for an admin to resolve. So roll back in
this order:

1. **Pause the backend queue worker** (its kill switch).
2. Deploy the previous bot. Unset the new variables if you want; an old bot ignores them.
3. Leave the worker paused, or resume it knowing that timeouts will be `UNCERTAIN`.

Keep `data/send-text-ledger.json` in place during a rollback. When the new bot returns, it
still knows every id it sent.

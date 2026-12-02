# LivSight WhatsApp Bot — Ops runbook

Quick actions when Discord alerts fire. All alerts use prefix `[LivSight Bot]`.

**Quick checks (no SSH):**

- DM the bot phone: `#ping` or `#status` (direct message only — not in vendor groups)
- Uptime Kuma: `https://bot-health.livsight.com/health` or `curl http://127.0.0.1:3099/health` on VPS
- PM2: `pm2 logs whatsapp-bot-core --lines 100`

See also: [QR_RECOVERY.md](./QR_RECOVERY.md), [DEPLOY_STAGING.md](./DEPLOY_STAGING.md), [UPTIME_KUMA.md](./UPTIME_KUMA.md).

---

## WhatsApp session

| Alert | Meaning | First action |
|-------|---------|--------------|
| WhatsApp déconnecté. Reconnexion en cours... | Recoverable disconnect; bot will retry with backoff | Wait 2–5 min; check `#status`. If persists → SSH `pm2 logs whatsapp-bot-core` |
| WhatsApp toujours déconnecté (N min) | Still disconnected after reminder delay | SSH: check network, `pm2 restart whatsapp-bot-core`; see [QR_RECOVERY.md](./QR_RECOVERY.md) if LOGOUT |
| Session WhatsApp fermée (LOGOUT). Rescanner le QR | Fatal disconnect — session logged out | Follow [QR_RECOVERY.md](./QR_RECOVERY.md): restore session backup or scan new QR on VPS |
| Échec connexion WhatsApp — rescanner le QR | Auth failure during connect | Same as LOGOUT runbook |
| QR non scanné depuis N min | QR displayed but not scanned | SSH + scan QR (`pm2 logs` shows QR or `qr-code.png` in app dir) |
| Lien avec le navigateur WhatsApp perdu — envois bloqués. Redémarrage du bot. | The bot lost its link to its own browser while WhatsApp stayed connected. It cannot send. It exits and PM2 restarts it | Expect "Bot en ligne — WhatsApp prêt" within about a minute. If not → `pm2 logs whatsapp-bot-core`, `pgrep -af chrome` for orphans. **Count these: see "Lost link to the browser" below** |
| WhatsApp non prêt depuis N min | Client state not CONNECTED | `pm2 restart whatsapp-bot-core`; check Chrome orphans: `pgrep -af chrome` |
| Bot reconnecté — WhatsApp OK | Recovery (informational) | No action |

---

## Lost link to the browser (watch closely)

**What it is.** The bot drives WhatsApp Web through a headless browser over a debugging
connection. That connection can close while the browser and WhatsApp stay healthy. The bot
can then neither send nor read the WhatsApp state, and WhatsApp emits no disconnect event.

**Why it matters.** Before the fix of 2026-12-02 the bot kept answering `ready: true` in this
state. Every queued message failed with `send_unconfirmed` and became `UNCERTAIN` in the
backend queue, needing an admin to re-queue each one, until someone restarted the bot. Found
on 2026-12-02 during the LIV-218 and LIV-194 live runs (LIV-221).

**What the bot does now.**

- `/health` answers `ready: false` and `pageReachable: false` (HTTP 503), so Uptime Kuma sees
  it and the backend queue pauses by itself.
- Send routes answer 503 `bot_not_ready` and record nothing: no message becomes `UNCERTAIN`.
- The bot logs `browser_link_lost`, sends the Discord alert above, and exits after
  `BOT_EXIT_ON_FATAL_DELAY_MS` (8 s) so PM2 starts a clean process. With
  `BOT_EXIT_ON_FATAL_DISCONNECT=false` it stays up and not ready instead: do not set that on a
  server.

**Known trigger.** On a Mac, headless Chrome closes the connection each time the display
turns off (six drops out of six matched the system power log to the second). The reason
inside Chrome is not known. A server without a display does not have this trigger.

**What is not known.** The staging and production bots were never inspected for this. It is
not known whether their link ever drops for another reason.

**What to watch after each deploy, for the first week.**

| Signal | Where | Healthy |
|---|---|---|
| "Lien avec le navigateur WhatsApp perdu" alerts | Discord | None. One is worth a look; repeats mean a real problem on that server |
| `browser_link_lost` log lines | `pm2 logs whatsapp-bot-core \| grep browser_link_lost` | None |
| Restart count | `pm2 status` (↺ column) | Not climbing between deploys |
| `/health` | Uptime Kuma, or `curl -s http://127.0.0.1:3099/health` | `ready: true`, `pageReachable: true`, `whatsappState: "CONNECTED"` |
| `UNCERTAIN` messages | Dashboard queue page, or `GET /api/whatsapp/outbound-queue/summary` | 0 |

Each restart costs about a minute during which the bot does not listen to the merchant
groups. Whether orders posted in that minute are picked up afterwards has not been verified,
so a bot that restarts often must be investigated, not left to self-heal.

**If it repeats on a server.** Record the time of each drop and compare with what the
server was doing (deploy, memory pressure with `free -m`, Chrome crashes in `pm2 logs`).
The close itself can be seen by logging the debugging WebSocket's close code; on the Mac it
was 1006 with the browser closing first and no error on the bot's side.

**Local development.** Keep the display awake while the bot runs, or it will drop at the
next display sleep: `caffeinate -d` in a spare terminal.

---

## Core API (orders)

| Alert | Meaning | First action |
|-------|---------|--------------|
| Session API LivSight expirée. Commandes bloquées | JWT expired; bot re-logins automatically | Usually self-heals; if repeats → check `CORE_BOT_USERNAME` / `CORE_BOT_PASSWORD` in `.env` |
| Reconnexion à l'API LivSight... | Re-login in progress | Wait; watch for "reconnecté à l'API" |
| Bot reconnecté à l'API LivSight. Commandes OK | API auth recovered | No action |
| Échec connexion API LivSight. Vérifier identifiants bot | Re-login failed (401 persists) | Verify bot user on staging gateway; fix `.env` credentials; `pm2 restart whatsapp-bot-core` |
| API LivSight indisponible (erreurs serveur). Pause commandes ~N min | Circuit breaker open after repeated 5xx | Wait for cooldown (~15 min default); check gateway/backend health; failed orders → `failed-orders/` JSON |

---

## Orders and groups

| Alert | Meaning | First action |
|-------|---------|--------------|
| Commande non enregistrée — Tel … | Order save failed (API/validation) | Check `wwebjs-bot/failed-orders/` on VPS for JSON payload; replay manually on dashboard |
| Groupe non lié — envoyer #link | No client linked to WhatsApp group | Vendor sends `#link` in group; admin pastes group id on client profile in dashboard |
| Impossible d'identifier le client pour ce groupe | Lookup error (not 404) | Check gateway logs; verify bot JWT and `/api/users/whatsapp/{groupId}` |

---

## Informational

| Alert | Meaning | First action |
|-------|---------|--------------|
| Bot en ligne — WhatsApp prêt | Startup after deploy/restart | No action |
| Bot OK — WhatsApp et API connectés | Daily heartbeat (24h) | No action if `#status` shows OK |

---

## SSH cheat sheet (bot VPS)

```bash
cd /opt/livsight-whatsapp-core/wwebjs-bot
pm2 status
pm2 logs whatsapp-bot-core --lines 80
bash scripts/verify-bot-health.sh
ls -la failed-orders/
tail -20 logs/bot-core-out.log
tail -50 logs/watchdog.log
crontab -l | grep watchdog
```

**Auto-restart:** cron runs [devops/watchdog-bot-health.sh](../devops/watchdog-bot-health.sh) every 5 minutes (user `deploy`). DevOps folder: [../devops/](../devops/).

Log rotation: install [scripts/logrotate-bot.conf](../scripts/logrotate-bot.conf) as `/etc/logrotate.d/livsight-bot` (see [DEPLOY_STAGING.md](./DEPLOY_STAGING.md)).

---

## Outbound WhatsApp (backend → bot)

Internal HTTP on the health server (`BOT_HEALTH_PORT`, default `3099`). Auth: header `X-Bot-Internal-Token` must match `BOT_INTERNAL_TOKEN`. Set `BOT_OUTBOUND_ENABLED=false` to disable.

| Endpoint | Purpose |
|----------|---------|
| `POST /internal/send-document` | PDF relevé to **group** `@g.us` (existing) |
| `POST /internal/send-document-dm` | PDF DM to **phone** (`@c.us` / LID) — e.g. HR payslips |
| `POST /internal/send-text-dm` | Text DM to **phone** — e.g. payslip download link |
| `POST /internal/send-text` | Plain text to **one** group (broadcast orchestration is on Spring). Optional `request_id` makes it a recorded queue send |
| `GET /internal/send-text/by-request/<request_id>` | Result of a queue send: `not_seen`, `started`, `sent`, `failed` |
| `POST /internal/issue-reminders/send` | Issue reminder DM to assignee phone (`@c.us`) |
| `POST /internal/reorganize-delivery-message` | Réorganiser un message livraison collé (OpenAI, admin/agent) |
| `POST /internal/draft-issue-from-notes` | Brouillon tâche (titre + description) depuis notes brutes |
| `POST /internal/polish-issue-report` | Améliorer un rapport de mission |
| `POST /internal/polish-issue-rejection-reason` | Améliorer un motif de rejet de rapport |

**Nginx (si `WHATSAPP_BOT_BASE_URL=https://bot-health.livsight.com`)** — ajouter le proxy pour **chaque** route `/internal/*` (voir [deploy/nginx-bot-health.conf.example](../deploy/nginx-bot-health.conf.example)). Sans cela, le core reçoit une **404 nginx** → dashboard / app agent : « Assistance IA indisponible » / « Le bot a refusé… ». Les routes **Issue AI** (`draft-issue-from-notes`, `polish-issue-report`, `polish-issue-rejection-reason`) doivent être présentes sur le VPS prod.

**Queued sends (backend queue, `request_id`, lookup, send lock, ledger file, rollback):** see [WHATSAPP_SEND_CONTRACT.md](WHATSAPP_SEND_CONTRACT.md). Failed sends return a fixed `message`; the raw error is in the bot log.

**Send text — success**

```bash
curl -sS -X POST "http://127.0.0.1:3099/internal/send-text" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{
    "whatsapp_group_id": "120363424985037911@g.us",
    "message": "Test LivSight — message texte OK"
  }'
```

Expect `200`: `{ "success": true, "sent": true, "whatsapp_group_id": "…@g.us", "message_id": "…" }`.

Optional: `"dry_run": true` validates only (no WhatsApp send); `message_id` is `null`.

**Body rules:** `whatsapp_group_id` must end with `@g.us`; `message` required, max **4000** characters.

**Send document DM (payslip / private PDF) — success**

```bash
curl -sS -X POST "http://127.0.0.1:3099/internal/send-document-dm" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{
    "recipient_phone": "693663641",
    "filename": "bulletin_paie.pdf",
    "pdf_base64": "<base64 PDF>",
    "caption": "Bulletin de paie — septembre 2026"
  }'
```

Expect `200`: `{ "success": true, "sent": true, "recipient": "237…@c.us", "filename": "…", "message_id": "…" }`.

**Body rules:** `recipient_phone` required (digits; local CM 9-digit mobiles get `237` prefix); `filename` must end with `.pdf`; `pdf_base64` required; `caption` optional, max **1024**.

**Errors (same style as send-document)**

| Status | When |
|--------|------|
| 401 | Missing/invalid `X-Bot-Internal-Token` |
| 400 | Validation (`validation_error`) |
| 503 | Bot not ready — `"WhatsApp client is not ready"` |
| 502 | WhatsApp send failed (`send_failed`) |

**Issue reminder DM — success**

Core schedules reminders and calls the bot with an assignee phone. The bot formats French copy and DMs `@c.us`. Scheduling / status re-check stay on Core.

```bash
curl -sS -X POST "http://127.0.0.1:3099/internal/issue-reminders/send" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{
    "issueId": 1,
    "type": "created",
    "recipientPhone": "+237690123456",
    "title": "Faire l inventaire du stock",
    "description": "Comptage entrepôt",
    "priority": "high",
    "dueDate": "2026-09-26T18:00:00+01:00",
    "assignedBy": "Eric",
    "idempotencyKey": "issue:1:created:v1"
  }'
```

Expect `200`: `{ "success": true, "sent": true, "issueId": 1, "type": "created", "recipient": "…@c.us", "message_id": "…" }`.

`type`: `created` | `reassigned` | `due_24h` | `due_3h` | `due_now` | `overdue_2h` | `overdue_repeat` | `resolved_review` | `report_rejected` | `closed`.  
`idempotencyKey` required — opaque string from Core (may include a datetime like `2026-09-26T15:30`); same key twice → `409` `{ "error": "duplicate" }`.  
`dueDate` optional ISO **offset datetime** (e.g. `2026-09-26T15:30:00+01:00`); DMs show full date + time in `TIME_ZONE`. Date-only legacy values may appear as `…T18:00`.  
`reason` required for `report_rejected` (admin rejection text).  
`resolved_review` → admins (title + person in charge); `report_rejected` / `closed` → assignee with title (agents may juggle several issues).  
Optional `"dry_run": true` validates/formats only. Description has no max from Core; WhatsApp display soft-truncates.

| Status | When |
|--------|------|
| 401 | Missing/invalid token |
| 400 | Validation |
| 409 | Duplicate `idempotencyKey` |
| 503 | Bot not ready |
| 502 | WhatsApp send failed |

```bash
# Empty message → 400
curl -sS -X POST "http://127.0.0.1:3099/internal/send-text" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{"whatsapp_group_id":"120363424985037911@g.us","message":"   "}'
```

**Reorganize delivery paste (IA) — success**

```bash
curl -sS -X POST "http://127.0.0.1:3099/internal/reorganize-delivery-message" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{"text":"675403331 bastos crème 9500"}'
```

Expect `200`: `{ "success": true, "reorganized_text": "…", "via_ai": true }`.

Via nginx public (après ajout de la location) :

```bash
curl -sS -X POST "https://bot-health.livsight.com/internal/reorganize-delivery-message" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{"text":"675403331 bastos crème 9500"}'
```

| Status | When |
|--------|------|
| 401 | Missing/invalid `X-Bot-Internal-Token` |
| 400 | Empty / invalid `text` |
| 422 | OpenAI could not extract phone or amount |
| 503 | `OPENAI_API_KEY` missing on bot |
| 404 (nginx HTML) | Location nginx manquante — voir exemple deploy |

**Issue AI assist (Mes tâches) — success**

Body: `{ "text": "…" }` for all three. Expect `200` with `success: true`.

```bash
# Brouillon tâche → { title, description }
curl -sS -X POST "http://127.0.0.1:3099/internal/draft-issue-from-notes" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{"text":"inventaire stock entrepot avant lundi"}'

# Rapport mission → { report }
curl -sS -X POST "http://127.0.0.1:3099/internal/polish-issue-report" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{"text":"jai fait le comptage ok 12 cartons"}'

# Motif rejet → { reason }
curl -sS -X POST "http://127.0.0.1:3099/internal/polish-issue-rejection-reason" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{"text":"photos floues refaire"}'
```

Via nginx (après ajout des 3 locations) :

```bash
curl -sS -X POST "https://bot-health.livsight.com/internal/draft-issue-from-notes" \
  -H "Content-Type: application/json" \
  -H "X-Bot-Internal-Token: $BOT_INTERNAL_TOKEN" \
  -d '{"text":"inventaire stock entrepot avant lundi"}'
```

| Status | When |
|--------|------|
| 401 | Missing/invalid token |
| 400 | Empty / invalid `text` |
| 503 | `OPENAI_API_KEY` missing / handler unavailable |
| 404 (nginx HTML) | Location nginx manquante — coller les 3 blocs depuis [nginx-bot-health.conf.example](../deploy/nginx-bot-health.conf.example) |

---

## Staff commands (DM only)

| Command | Reply |
|---------|--------|
| `#ping` | Pong + uptime |
| `#status` | WhatsApp, Core API, circuit breaker, order counters, CLIENT_ID |

These work only in a **direct message** to the bot — ignored in vendor groups.

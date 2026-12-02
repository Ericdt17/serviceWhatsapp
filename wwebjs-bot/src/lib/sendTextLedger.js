"use strict";

/**
 * Durable ledger of queue sends, keyed by request id (LIV-221).
 *
 * The backend queue (LIV-218) sends each message with a request_id. The bot
 * records "started" on disk before it sends, and "sent" + message id (or
 * "failed") after. After a crash, a timeout or a retry the backend can look
 * the id up and learn what happened instead of sending twice.
 *
 * Stricter than issueReminderIdempotency on purpose:
 *  - "started" is on disk before the send (that module's in-flight set is
 *    memory-only);
 *  - writes are atomic (temp file + rename), so a crash mid-write cannot
 *    corrupt the file;
 *  - a failed "started" write is an error and the send must not happen;
 *  - an unreadable file makes the ledger unavailable — it never starts empty,
 *    because an empty ledger would let the backend resend everything;
 *  - eviction at the max never removes a "started" row.
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_FILE = "data/send-text-ledger.json";
const DEFAULT_MAX_ENTRIES = 5000;
const STATUSES = new Set(["started", "sent", "failed"]);

class LedgerUnavailableError extends Error {
  constructor(message) {
    super(message || "Send ledger is unavailable");
    this.name = "LedgerUnavailableError";
    this.code = "ledger_unavailable";
  }
}

function ledgerConfig() {
  const file = (process.env.WA_SEND_LEDGER_FILE || DEFAULT_FILE).trim();
  const maxEntries = parseInt(
    process.env.WA_SEND_LEDGER_MAX_ENTRIES || String(DEFAULT_MAX_ENTRIES),
    10
  );
  return {
    filePath: path.isAbsolute(file) ? file : path.join(process.cwd(), file),
    maxEntries:
      Number.isFinite(maxEntries) && maxEntries > 0
        ? maxEntries
        : DEFAULT_MAX_ENTRIES,
  };
}

/**
 * @param {{ filePath: string, maxEntries?: number }} options
 */
function createSendTextLedger(options) {
  const filePath = options.filePath;
  const maxEntries =
    Number.isFinite(options.maxEntries) && options.maxEntries > 0
      ? options.maxEntries
      : DEFAULT_MAX_ENTRIES;

  /** @type {Map<string, { status: string, messageId: string|null, error: string|null, groupId: string|null, startedAt: string, updatedAt: string }>} */
  let entries = new Map();
  let available = true;

  function load() {
    let raw;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return; // first run: empty ledger is correct
      available = false;
      console.error(
        `[sendTextLedger] Cannot read ${filePath}: ${err.message}. Queue sends are refused until this is fixed.`
      );
      return;
    }

    try {
      const parsed = JSON.parse(raw);
      const stored = parsed?.entries;
      if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
        throw new Error("missing entries object");
      }
      const loaded = new Map();
      for (const [id, entry] of Object.entries(stored)) {
        if (!id || !entry || !STATUSES.has(entry.status)) {
          throw new Error(`invalid entry for id ${id}`);
        }
        loaded.set(id, {
          status: entry.status,
          messageId: entry.messageId ?? null,
          error: entry.error ?? null,
          groupId: entry.groupId ?? null,
          startedAt: entry.startedAt || entry.updatedAt || "",
          updatedAt: entry.updatedAt || entry.startedAt || "",
        });
      }
      entries = loaded;
    } catch (err) {
      // Fail closed. Leave the file exactly as it is for the operator.
      available = false;
      console.error(
        `[sendTextLedger] ${filePath} is not a valid ledger (${err.message}). Queue sends are refused until an operator repairs or removes it.`
      );
    }
  }

  function assertAvailable() {
    if (!available) throw new LedgerUnavailableError();
  }

  /** Drop the oldest sent/failed rows above the max. Started rows stay. */
  function evict() {
    if (entries.size <= maxEntries) return;
    const finished = [...entries.entries()]
      .filter(([, entry]) => entry.status !== "started")
      .sort((a, b) =>
        String(a[1].updatedAt).localeCompare(String(b[1].updatedAt))
      );
    for (const [id] of finished) {
      if (entries.size <= maxEntries) break;
      entries.delete(id);
    }
  }

  /** Atomic write: temp file in the same directory, then rename. Throws. */
  function persist() {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp-${process.pid}`;
    const payload = {
      version: 1,
      entries: Object.fromEntries(entries),
      updatedAt: new Date().toISOString(),
    };
    try {
      fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      fs.renameSync(tmpPath, filePath);
    } catch (err) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        /* nothing to clean up */
      }
      throw err;
    }
  }

  function isAvailable() {
    return available;
  }

  /**
   * @param {string} requestId
   * @returns {{ status: string, messageId: string|null, error: string|null } | null}
   */
  function get(requestId) {
    assertAvailable();
    const entry = entries.get(requestId);
    if (!entry) return null;
    return {
      status: entry.status,
      messageId: entry.messageId,
      error: entry.error,
    };
  }

  /**
   * Decide what to do with a request id and, when a send is allowed, record
   * "started" on disk. Synchronous on purpose: check and write are one step,
   * so two concurrent requests with the same id cannot both get "send".
   *
   * @param {string} requestId
   * @param {{ groupId?: string }} [meta]
   * @returns {{ action: "send" } | { action: "replay", messageId: string|null } | { action: "in_progress" }}
   * @throws {LedgerUnavailableError} when the ledger cannot be read or the
   *   "started" row cannot be written. The caller must not send.
   */
  function begin(requestId, meta = {}) {
    assertAvailable();
    const existing = entries.get(requestId);
    if (existing?.status === "sent") {
      return { action: "replay", messageId: existing.messageId };
    }
    if (existing?.status === "started") {
      return { action: "in_progress" };
    }

    // Not seen, or failed (the backend is retrying): record started, then send.
    const snapshot = new Map(entries);
    const now = new Date().toISOString();
    entries.set(requestId, {
      status: "started",
      messageId: null,
      error: null,
      groupId: meta.groupId || existing?.groupId || null,
      startedAt: now,
      updatedAt: now,
    });
    evict();
    try {
      persist();
    } catch (err) {
      entries = snapshot;
      console.error(
        `[sendTextLedger] Could not record started for ${requestId}: ${err.message}`
      );
      throw new LedgerUnavailableError(
        "Could not record the send as started"
      );
    }
    return { action: "send" };
  }

  /** Record the outcome of a send that already happened. Never throws. */
  function finish(requestId, patch) {
    const existing = entries.get(requestId);
    if (!existing) return;
    entries.set(requestId, {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    evict();
    try {
      persist();
    } catch (err) {
      // The send is done; the file still says "started", which the backend
      // reads as uncertain. That is the safe side: no second send.
      console.error(
        `[sendTextLedger] Could not record ${patch.status} for ${requestId}: ${err.message}`
      );
    }
  }

  /**
   * @param {string} requestId
   * @param {string|null} messageId
   */
  function markSent(requestId, messageId) {
    finish(requestId, {
      status: "sent",
      messageId: messageId || null,
      error: null,
    });
  }

  /**
   * @param {string} requestId
   * @param {string} errorCode stable code, e.g. "send_failed"
   */
  function markFailed(requestId, errorCode) {
    finish(requestId, {
      status: "failed",
      messageId: null,
      error: errorCode || "send_failed",
    });
  }

  load();

  return { isAvailable, get, begin, markSent, markFailed };
}

let defaultLedger = null;

/** Process-wide ledger from WA_SEND_LEDGER_FILE / WA_SEND_LEDGER_MAX_ENTRIES. */
function getDefaultLedger() {
  if (!defaultLedger) {
    defaultLedger = createSendTextLedger(ledgerConfig());
  }
  return defaultLedger;
}

/** @internal — tests only */
function resetForTests() {
  defaultLedger = null;
}

module.exports = {
  DEFAULT_FILE,
  DEFAULT_MAX_ENTRIES,
  LedgerUnavailableError,
  ledgerConfig,
  createSendTextLedger,
  getDefaultLedger,
  resetForTests,
};

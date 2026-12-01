"use strict";

/**
 * One in-process send lock for the WhatsApp client (LIV-221).
 *
 * Every send in this process goes through withSendLock, so backend-requested
 * sends and bot-originated replies never overlap, and each send starts at
 * least WA_SEND_MIN_INTERVAL_MS after the previous one settled.
 *
 * This is a lock, not a queue: nothing is persisted, callers just wait.
 * It is NOT reentrant. Never call client.sendMessage / msg.reply /
 * chat.sendMessage from inside withSendLock — the inner call would wait on
 * the outer one forever.
 */

const { assertGroupSendAllowed } = require("./waSendAllowlist");

const DEFAULT_MIN_INTERVAL_MS = 1000;
const INSTALLED = Symbol.for("livsight.waSendLock.installed");

/** Tail of the chain: resolves when the last queued send has settled. */
let tail = Promise.resolve();
/** In-flight send (0 or 1) plus waiters. */
let depth = 0;
/** Date.now() when the last send settled; null before the first send. */
let lastSettledAt = null;

function getMinIntervalMs() {
  const raw = process.env.WA_SEND_MIN_INTERVAL_MS;
  if (raw == null || String(raw).trim() === "") return DEFAULT_MIN_INTERVAL_MS;
  const parsed = Number(String(raw).trim());
  return Number.isFinite(parsed) && parsed >= 0
    ? Math.floor(parsed)
    : DEFAULT_MIN_INTERVAL_MS;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run fn once every earlier caller has settled and the minimum gap has passed.
 * Resolves or rejects with fn's own outcome. A rejection releases the lock.
 *
 * @template T
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
function withSendLock(fn) {
  depth += 1;
  const run = tail.then(async () => {
    try {
      if (lastSettledAt !== null) {
        const waitMs = lastSettledAt + getMinIntervalMs() - Date.now();
        if (waitMs > 0) await sleep(waitMs);
      }
      return await fn();
    } finally {
      lastSettledAt = Date.now();
      depth -= 1;
    }
  });
  tail = run.catch(() => {});
  return run;
}

/** In-flight send (0 or 1) plus callers waiting on the lock. */
function getSendLockDepth() {
  return depth;
}

/**
 * Route client.sendMessage through the lock. Chat.sendMessage and
 * Message.reply call client.sendMessage, so they are covered too.
 * A send to a group that is off WA_SEND_GROUP_ALLOWLIST rejects with a
 * GroupNotAllowedError (code "group_not_allowed") and is never sent.
 * Safe to call more than once: the client is wrapped only the first time.
 *
 * @param {{ sendMessage: Function }} client
 */
function installSendLock(client) {
  if (!client || typeof client.sendMessage !== "function") return client;
  if (client[INSTALLED]) return client;
  const original = client.sendMessage;
  client.sendMessage = function lockedSendMessage(...args) {
    try {
      // WA_SEND_GROUP_ALLOWLIST: refuse an unlisted group before queueing.
      assertGroupSendAllowed(args[0]);
    } catch (err) {
      return Promise.reject(err);
    }
    return withSendLock(() => original.apply(client, args));
  };
  client[INSTALLED] = true;
  return client;
}

/** @internal — tests only */
function resetForTests() {
  tail = Promise.resolve();
  depth = 0;
  lastSettledAt = null;
}

module.exports = {
  DEFAULT_MIN_INTERVAL_MS,
  withSendLock,
  getSendLockDepth,
  getMinIntervalMs,
  installSendLock,
  resetForTests,
};

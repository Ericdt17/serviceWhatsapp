"use strict";

const config = require("../config");
const coreApi = require("../services/coreApiClient");
const botAlerts = require("./botAlerts");
const { isOpen, remainingOpenMs } = require("./coreApiCircuitBreaker");
const botMetrics = require("./botMetrics");
const botRuntimeState = require("./botRuntimeState");

const DEFAULT_STATE_READ_TIMEOUT_MS = 5000;

function stateReadTimeoutMs() {
  const parsed = Number(process.env.BOT_STATE_READ_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_STATE_READ_TIMEOUT_MS;
}

/**
 * Reads the WhatsApp state from the page, bounded in time.
 * `reachable` is false when the read throws or does not answer: the client is
 * not started yet, or this process lost its link to the browser page.
 * @param {{ getState: () => Promise<string|null> }} client
 * @returns {Promise<{ state: string|null, reachable: boolean }>}
 */
async function readWhatsappState(client) {
  let timer = null;
  try {
    const state = await Promise.race([
      client.getState(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("state read timed out")),
          stateReadTimeoutMs()
        );
      }),
    ]);
    return { state: state ?? null, reachable: true };
  } catch {
    return { state: null, reachable: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Shared health probe for /health, botAlerts heartbeat, and DM #status.
 *
 * WhatsApp counts as ready only while the page answers. The "ready" event
 * fires once and stays true after the link to the page is lost, so on its own
 * it reported ready while every send failed (LIV-221 follow-up, 2026-12-02).
 * @param {{ client: object, clientReady: boolean }} ctx
 */
async function getBotHealthStatus({ client, clientReady }) {
  const { state, reachable } = await readWhatsappState(client);
  const whatsappReady =
    reachable && (Boolean(clientReady) || state === "CONNECTED");

  let coreApiOk = true;
  let coreApiError = null;
  let coreApiSkipped = !config.USE_CORE_API;

  if (config.USE_CORE_API && whatsappReady) {
    const coreCheck = await coreApi.checkCoreApiHealth();
    coreApiOk = coreCheck.ok;
    coreApiError = coreCheck.error || null;
    coreApiSkipped = Boolean(coreCheck.skipped);
    if (!coreApiOk) {
      botAlerts.notifyCoreApiHealthDown();
    } else {
      botAlerts.notifyCoreApiHealthRecovered();
    }
  }

  const ready = whatsappReady && coreApiOk;
  return {
    ready,
    state,
    pageReachable: reachable,
    clientReady: Boolean(clientReady),
    lastReadyAt: botRuntimeState.getLastReadyAt(),
    coreApiOk,
    coreApiError,
    coreApiSkipped,
    circuitOpen: isOpen(),
    circuitRemainingMs: isOpen() ? remainingOpenMs() : 0,
    metrics: botMetrics.snapshot(),
    clientId: process.env.CLIENT_ID || null,
    useCoreApi: config.USE_CORE_API,
  };
}

module.exports = { getBotHealthStatus, readWhatsappState };

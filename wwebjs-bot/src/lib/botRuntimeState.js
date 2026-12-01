"use strict";

let clientReady = false;
/** ISO time of the latest transition to WhatsApp-ready; kept when ready drops. */
let lastReadyAt = null;

function setClientReady(value) {
  const next = Boolean(value);
  if (next && !clientReady) {
    lastReadyAt = new Date().toISOString();
  }
  clientReady = next;
}

function isClientReady() {
  return clientReady;
}

/**
 * When the WhatsApp client last became ready (LIV-221, /health lastReadyAt).
 * This is the WhatsApp transition only; /health `ready` also needs Core API.
 * @returns {string | null}
 */
function getLastReadyAt() {
  return lastReadyAt;
}

/** @internal — tests only */
function resetForTests() {
  clientReady = false;
  lastReadyAt = null;
}

module.exports = {
  setClientReady,
  isClientReady,
  getLastReadyAt,
  resetForTests,
};

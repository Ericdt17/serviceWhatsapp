"use strict";

const WATCHED = Symbol.for("livsight.waBrowserLink.watched");

/**
 * Watches the link between this process and the WhatsApp browser.
 *
 * The bot drives WhatsApp Web through a browser over a debugging connection.
 * That connection can close while the browser and WhatsApp stay healthy
 * (seen 2026-12-02: sends failed with "Attempted to use detached Frame" while
 * the page was connected and synced). WhatsApp emits no "disconnected" event
 * then, so nothing else in the bot notices.
 *
 * A close is expected, and not reported, when the bot is shutting down or when
 * the library closes the browser itself after a WhatsApp disconnect (the
 * reconnect scheduler handles that case).
 *
 * @param {{
 *   isShuttingDown: () => boolean,
 *   onLost: () => void,
 * }} options
 */
function createBrowserLinkWatch(options) {
  const { isShuttingDown, onLost } = options;
  let closeExpected = false;

  /** The next browser close is the library's own (WhatsApp disconnect). */
  function expectClose() {
    closeExpected = true;
  }

  /** A browser is in use again: a later close is a loss. */
  function reset() {
    closeExpected = false;
  }

  /**
   * Starts watching the client's current browser. Safe to call repeatedly:
   * each browser is watched once, and a new browser after a reconnect is
   * picked up by the next call.
   * @param {{ pupBrowser?: { on?: Function } }} client
   * @returns {boolean} true when this call attached the watch
   */
  function watch(client) {
    const browser = client && client.pupBrowser;
    if (!browser || typeof browser.on !== "function") return false;
    if (browser[WATCHED]) return false;
    browser[WATCHED] = true;
    browser.on("disconnected", () => {
      if (isShuttingDown() || closeExpected) return;
      onLost();
    });
    return true;
  }

  return { expectClose, reset, watch };
}

module.exports = { createBrowserLinkWatch };

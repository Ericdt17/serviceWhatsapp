"use strict";

/**
 * Puppeteer launch options that leave SIGINT and SIGTERM to the handlers below.
 *
 * By default Puppeteer handles them too, and on SIGINT (what PM2 sends on a
 * restart) it kills Chrome and exits at once. The shutdown below was cut short,
 * and a session half written to disk can ask for a new QR scan (LIV-234).
 * SIGHUP stays with Puppeteer: nothing else here closes Chrome on it.
 */
const BROWSER_SIGNAL_OPTIONS = Object.freeze({
  handleSIGINT: false,
  handleSIGTERM: false,
});

let shuttingDown = false;

function isShuttingDown() {
  return shuttingDown;
}

/**
 * @param {{
 *   client: import('whatsapp-web.js').Client,
 *   healthServer?: import('http').Server | null,
 *   clearReconnectTimer?: () => void,
 *   destroyTimeoutMs?: number,
 * }} options
 */
function registerGracefulShutdown(options) {
  const {
    client,
    healthServer = null,
    clearReconnectTimer,
    destroyTimeoutMs = 20000,
  } = options;

  const shutdown = async (signal, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`\n[shutdown] Received ${signal}, shutting down gracefully...`);

    if (typeof clearReconnectTimer === "function") {
      clearReconnectTimer();
    }

    const destroyWithTimeout = () =>
      Promise.race([
        client.destroy().catch((err) => {
          console.error("[shutdown] client.destroy() error:", err.message);
        }),
        new Promise((resolve) => setTimeout(resolve, destroyTimeoutMs)),
      ]);

    await destroyWithTimeout();

    // Force-kill the Chrome subprocess so it doesn't outlive this process as a
    // zombie (common on macOS when the parent exits before the child closes).
    try {
      const browserProc = client.pupBrowser?.process?.();
      if (browserProc && !browserProc.killed) {
        browserProc.kill("SIGKILL");
      }
    } catch {
      /* ignore — browser may already be gone */
    }

    if (healthServer) {
      await new Promise((resolve) => {
        healthServer.close((err) => {
          if (err) {
            console.error("[shutdown] health server close error:", err.message);
          }
          resolve();
        });
      });
    }

    console.log("[shutdown] Done.");
    process.exit(exitCode);
  };

  process.once("SIGTERM", () => {
    shutdown("SIGTERM", 0).catch(() => process.exit(1));
  });

  process.once("SIGINT", () => {
    shutdown("SIGINT", 0).catch(() => process.exit(1));
  });
}

module.exports = {
  BROWSER_SIGNAL_OPTIONS,
  isShuttingDown,
  registerGracefulShutdown,
};

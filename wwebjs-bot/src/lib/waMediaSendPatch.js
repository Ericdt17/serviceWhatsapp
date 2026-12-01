"use strict";

/**
 * Runtime fix for media sends (PDF, image, …) on the pinned whatsapp-web.js.
 *
 * Symptom: every media send fails inside WhatsApp Web with
 *   "Data passed to getter must include an id property (it's how we memoize)
 *    but got undefined"
 * while text sends work.
 *
 * Cause (upstream bug in whatsapp-web.js 1.34.7 against current WhatsApp Web):
 * window.WWebJS.sendMessage builds the outgoing message with
 *   { id: newMsgKey, …, ...mediaOptions }
 * and mediaOptions — the media model returned by processMediaData — carries an
 * internal own property `__x_id`. The spread copies it onto the message, where
 * it overrides the message's real id.
 *
 * Upstream fixes it by deleting `__x_id` from the message, but no release has
 * that yet and the library pin must not be bumped (see CLAUDE.md). So we do
 * the equivalent from our side: wrap processMediaData in the page and make
 * `__x_id` non-enumerable on the object it returns. A spread skips
 * non-enumerable properties, so the message keeps its own id; the media model
 * itself still has the value.
 *
 * Remove this module once the pinned library includes the upstream fix.
 */

const { MessageMedia } = require("whatsapp-web.js");

const INSTALLED = Symbol.for("livsight.waMediaSendPatch.installed");

/**
 * Runs INSIDE the WhatsApp Web page (serialized by Puppeteer): it must not
 * reference anything outside its own body. Idempotent.
 *
 * @returns {{ ok: true, patched: boolean } | { ok: false, reason: string }}
 */
function patchProcessMediaDataInPage() {
  const wwebjs = window.WWebJS;
  if (!wwebjs || typeof wwebjs.processMediaData !== "function") {
    return { ok: false, reason: "no_process_media_data" };
  }
  if (wwebjs.processMediaData.__livsightHidesXId) {
    return { ok: true, patched: false };
  }

  const original = wwebjs.processMediaData;
  const patched = async function (...args) {
    const mediaData = await original.apply(this, args);
    try {
      const descriptor =
        mediaData && Object.getOwnPropertyDescriptor(mediaData, "__x_id");
      if (descriptor && descriptor.enumerable && descriptor.configurable) {
        Object.defineProperty(mediaData, "__x_id", {
          ...descriptor,
          enumerable: false,
        });
      }
    } catch (_) {
      /* leave the media data as the library returned it */
    }
    return mediaData;
  };
  patched.__livsightHidesXId = true;
  wwebjs.processMediaData = patched;
  return { ok: true, patched: true };
}

/**
 * @param {unknown} content
 * @param {{ media?: unknown } | undefined} options
 */
function isMediaSend(content, options) {
  return (
    content instanceof MessageMedia ||
    Boolean(options && options.media instanceof MessageMedia)
  );
}

/**
 * Wrap client.sendMessage so the page patch is in place before every media
 * send. It is re-applied per send (cheap, idempotent) because the library
 * re-injects its helpers whenever the WhatsApp page reloads.
 *
 * Install this BEFORE installSendLock, so the lock wraps it and the patch and
 * the send run inside one lock hold. A failure to patch never blocks the send.
 *
 * @param {{ sendMessage: Function, pupPage?: object }} client
 */
function installMediaSendPatch(client) {
  if (!client || typeof client.sendMessage !== "function") return client;
  if (client[INSTALLED]) return client;
  const original = client.sendMessage;

  client.sendMessage = async function mediaPatchedSendMessage(...args) {
    if (isMediaSend(args[1], args[2])) {
      const page = client.pupPage;
      const pageUsable =
        page &&
        typeof page.evaluate === "function" &&
        !(typeof page.isClosed === "function" && page.isClosed());
      if (pageUsable) {
        try {
          const result = await page.evaluate(patchProcessMediaDataInPage);
          if (result && result.ok === false) {
            console.log(
              `[waMediaSendPatch] page patch not applied: ${result.reason}`
            );
          }
        } catch (err) {
          console.log(
            `[waMediaSendPatch] page patch failed: ${err?.message || err}`
          );
        }
      }
    }
    return original.apply(client, args);
  };
  client[INSTALLED] = true;
  return client;
}

module.exports = {
  patchProcessMediaDataInPage,
  isMediaSend,
  installMediaSendPatch,
};

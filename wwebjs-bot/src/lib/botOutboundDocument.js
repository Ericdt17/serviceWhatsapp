"use strict";

const crypto = require("crypto");
const { MessageMedia } = require("whatsapp-web.js");

const WHATSAPP_GROUP_SUFFIX = /@g\.us$/;
const MAX_TEXT_MESSAGE_LENGTH = 4000;
const MAX_REQUEST_ID_LENGTH = 128;
// The id is used as a ledger key and in the lookup URL path: keep it URL-safe.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

function normalizeWhatsappGroupId(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed || !WHATSAPP_GROUP_SUFFIX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function validateSendDocumentBody(body) {
  const errors = [];
  const groupId = normalizeWhatsappGroupId(body?.whatsapp_group_id);

  if (!groupId) {
    errors.push("whatsapp_group_id must end with @g.us");
  }

  const filename = String(body?.filename || "").trim();
  if (!filename) {
    errors.push("filename is required");
  } else if (!filename.toLowerCase().endsWith(".pdf")) {
    errors.push("filename must end with .pdf");
  }

  const pdfBase64 = String(body?.pdf_base64 || "").trim();
  if (!pdfBase64) {
    errors.push("pdf_base64 is required");
  }

  const caption =
    body?.caption != null && String(body.caption).trim() !== ""
      ? String(body.caption).trim()
      : "";

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      groupId,
      filename,
      pdfBase64,
      caption,
    },
  };
}

function verifyInternalToken(headerValue, expectedToken) {
  if (!expectedToken) {
    return { ok: false, reason: "not_configured" };
  }
  const provided = String(headerValue || "").trim();
  if (!provided) {
    return { ok: false, reason: "missing" };
  }
  // Timing-safe: compare fixed-length sha256 digests, so neither the length
  // nor the first differing character of the token leaks through timing.
  const providedDigest = crypto.createHash("sha256").update(provided).digest();
  const expectedDigest = crypto
    .createHash("sha256")
    .update(String(expectedToken))
    .digest();
  if (!crypto.timingSafeEqual(providedDigest, expectedDigest)) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true };
}

/**
 * Message safe to return to the backend for a failed send. Never err.message:
 * raw errors can carry phone numbers or internals and are logged on the bot.
 * @param {unknown} err
 * @param {string} fallback fixed message for this endpoint
 */
function publicSendFailureMessage(err, fallback) {
  if (err && err.code === "not_on_whatsapp") {
    return "Phone number is not registered on WhatsApp";
  }
  return fallback;
}

async function sendDocumentToWhatsapp(client, payload) {
  const media = new MessageMedia(
    "application/pdf",
    payload.pdfBase64,
    payload.filename
  );
  const options = payload.caption ? { caption: payload.caption } : {};
  await client.sendMessage(payload.groupId, media, options);
}

function validateSendTextBody(body) {
  const errors = [];
  const groupId = normalizeWhatsappGroupId(body?.whatsapp_group_id);

  if (!groupId) {
    errors.push("whatsapp_group_id must end with @g.us");
  }

  const message =
    body?.message != null ? String(body.message) : "";
  const trimmedMessage = message.trim();
  if (!trimmedMessage) {
    errors.push("message is required");
  } else if (message.length > MAX_TEXT_MESSAGE_LENGTH) {
    errors.push(
      `message must be at most ${MAX_TEXT_MESSAGE_LENGTH} characters`
    );
  }

  // Optional. Absent (or null): legacy caller, no ledger. Present: queue send.
  let requestId = null;
  if (body?.request_id !== undefined && body?.request_id !== null) {
    const raw = body.request_id;
    if (typeof raw !== "string" || raw.trim() === "") {
      errors.push("request_id must be a non-empty string");
    } else if (raw.length > MAX_REQUEST_ID_LENGTH) {
      errors.push(
        `request_id must be at most ${MAX_REQUEST_ID_LENGTH} characters`
      );
    } else if (!REQUEST_ID_PATTERN.test(raw)) {
      errors.push(
        "request_id may only contain letters, digits, '.', '_', ':' and '-'"
      );
    } else {
      requestId = raw;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      groupId,
      message: trimmedMessage,
      dryRun: body?.dry_run === true,
      requestId,
    },
  };
}

/**
 * Same rule as the request_id field of POST /internal/send-text.
 * @param {unknown} value
 */
function isValidRequestId(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_REQUEST_ID_LENGTH &&
    REQUEST_ID_PATTERN.test(value)
  );
}

const AMBIGUOUS_ERROR_NAMES = new Set(["TimeoutError", "ProtocolError"]);
const AMBIGUOUS_ERROR_PATTERN =
  /timed out|timeout|target closed|session closed|protocol error|execution context was destroyed|frame was detached|detached frame|browser has disconnected|connection closed/i;

/**
 * True when a thrown send does not prove the message stayed unsent.
 * A Puppeteer timeout or a lost page/session can surface as an error while
 * the WhatsApp page still completes the send, so these must not be reported
 * as a retryable failure (that would invite a duplicate).
 * @param {unknown} err
 */
function isAmbiguousSendError(err) {
  if (!err) return false;
  if (AMBIGUOUS_ERROR_NAMES.has(err.name)) return true;
  return AMBIGUOUS_ERROR_PATTERN.test(String(err.message || err));
}

/**
 * @returns {Promise<string|null>} WhatsApp message id (_serialized) if available
 */
async function sendTextToWhatsapp(client, payload) {
  const sent = await client.sendMessage(payload.groupId, payload.message);
  const serialized = sent?.id?._serialized;
  return typeof serialized === "string" && serialized ? serialized : null;
}

module.exports = {
  MAX_TEXT_MESSAGE_LENGTH,
  MAX_REQUEST_ID_LENGTH,
  isAmbiguousSendError,
  isValidRequestId,
  publicSendFailureMessage,
  normalizeWhatsappGroupId,
  validateSendDocumentBody,
  validateSendTextBody,
  verifyInternalToken,
  sendDocumentToWhatsapp,
  sendTextToWhatsapp,
};

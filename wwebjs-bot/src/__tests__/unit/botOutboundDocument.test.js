"use strict";

const {
  validateSendDocumentBody,
  validateSendTextBody,
  verifyInternalToken,
  sendDocumentToWhatsapp,
  sendTextToWhatsapp,
  isAmbiguousSendError,
  MAX_TEXT_MESSAGE_LENGTH,
  MAX_REQUEST_ID_LENGTH,
} = require("../../lib/botOutboundDocument");

describe("botOutboundDocument", () => {
  describe("verifyInternalToken", () => {
    it("rejects when server token is not configured", () => {
      expect(verifyInternalToken("abc", null)).toEqual({ ok: false, reason: "not_configured" });
    });

    it("rejects missing header", () => {
      expect(verifyInternalToken(undefined, "secret")).toEqual({ ok: false, reason: "missing" });
    });

    it("rejects invalid token", () => {
      expect(verifyInternalToken("wrong", "secret")).toEqual({ ok: false, reason: "invalid" });
    });

    it("accepts matching token", () => {
      expect(verifyInternalToken("secret", "secret")).toEqual({ ok: true });
    });
  });

  describe("validateSendDocumentBody", () => {
    const validBase64 = Buffer.from("%PDF-1.4").toString("base64");

    it("accepts a valid payload", () => {
      const result = validateSendDocumentBody({
        whatsapp_group_id: "120363123456789012@g.us",
        filename: "rapport.pdf",
        pdf_base64: validBase64,
        caption: "Rapport de règlement",
      });
      expect(result.ok).toBe(true);
      expect(result.data.groupId).toBe("120363123456789012@g.us");
      expect(result.data.filename).toBe("rapport.pdf");
      expect(result.data.caption).toBe("Rapport de règlement");
    });

    it("rejects group id without @g.us", () => {
      const result = validateSendDocumentBody({
        whatsapp_group_id: "120363123456789012",
        filename: "rapport.pdf",
        pdf_base64: validBase64,
      });
      expect(result.ok).toBe(false);
      expect(result.errors).toContain("whatsapp_group_id must end with @g.us");
    });

    it("rejects missing pdf_base64", () => {
      const result = validateSendDocumentBody({
        whatsapp_group_id: "120363123456789012@g.us",
        filename: "rapport.pdf",
      });
      expect(result.ok).toBe(false);
      expect(result.errors).toContain("pdf_base64 is required");
    });

    it("rejects non-pdf filename", () => {
      const result = validateSendDocumentBody({
        whatsapp_group_id: "120363123456789012@g.us",
        filename: "rapport.txt",
        pdf_base64: validBase64,
      });
      expect(result.ok).toBe(false);
      expect(result.errors).toContain("filename must end with .pdf");
    });
  });

  describe("sendDocumentToWhatsapp", () => {
    it("sends MessageMedia with caption when provided", async () => {
      const sendMessage = jest.fn().mockResolvedValue({});
      const client = { sendMessage };

      await sendDocumentToWhatsapp(client, {
        groupId: "120363123456789012@g.us",
        filename: "rapport.pdf",
        pdfBase64: Buffer.from("%PDF-1.4").toString("base64"),
        caption: "Détail des transactions",
      });

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [chatId, media, options] = sendMessage.mock.calls[0];
      expect(chatId).toBe("120363123456789012@g.us");
      expect(media.mimetype).toBe("application/pdf");
      expect(media.filename).toBe("rapport.pdf");
      expect(options).toEqual({ caption: "Détail des transactions" });
    });

    it("omits caption option when empty", async () => {
      const sendMessage = jest.fn().mockResolvedValue({});
      const client = { sendMessage };

      await sendDocumentToWhatsapp(client, {
        groupId: "120363123456789012@g.us",
        filename: "rapport.pdf",
        pdfBase64: Buffer.from("%PDF-1.4").toString("base64"),
        caption: "",
      });

      const [, , options] = sendMessage.mock.calls[0];
      expect(options).toEqual({});
    });
  });

  describe("validateSendTextBody", () => {
    it("accepts a valid payload", () => {
      const result = validateSendTextBody({
        whatsapp_group_id: "120363123456789012@g.us",
        message: "Annonce LivSight",
      });
      expect(result.ok).toBe(true);
      expect(result.data.groupId).toBe("120363123456789012@g.us");
      expect(result.data.message).toBe("Annonce LivSight");
      expect(result.data.dryRun).toBe(false);
    });

    it("accepts dry_run true", () => {
      const result = validateSendTextBody({
        whatsapp_group_id: "120363123456789012@g.us",
        message: "Test",
        dry_run: true,
      });
      expect(result.ok).toBe(true);
      expect(result.data.dryRun).toBe(true);
    });

    it("rejects group id without @g.us", () => {
      const result = validateSendTextBody({
        whatsapp_group_id: "120363123456789012",
        message: "Hello",
      });
      expect(result.ok).toBe(false);
      expect(result.errors).toContain("whatsapp_group_id must end with @g.us");
    });

    it("rejects empty message", () => {
      const result = validateSendTextBody({
        whatsapp_group_id: "120363123456789012@g.us",
        message: "   ",
      });
      expect(result.ok).toBe(false);
      expect(result.errors).toContain("message is required");
    });

    it("rejects message longer than MAX_TEXT_MESSAGE_LENGTH", () => {
      const result = validateSendTextBody({
        whatsapp_group_id: "120363123456789012@g.us",
        message: "x".repeat(MAX_TEXT_MESSAGE_LENGTH + 1),
      });
      expect(result.ok).toBe(false);
      expect(result.errors).toContain(
        `message must be at most ${MAX_TEXT_MESSAGE_LENGTH} characters`
      );
    });
  });

  describe("sendTextToWhatsapp", () => {
    it("sends plain text and returns serialized message id", async () => {
      const sendMessage = jest.fn().mockResolvedValue({
        id: { _serialized: "true_120363@g.us_ABCDEF" },
      });
      const client = { sendMessage };

      const messageId = await sendTextToWhatsapp(client, {
        groupId: "120363123456789012@g.us",
        message: "Hello group",
      });

      expect(sendMessage).toHaveBeenCalledWith(
        "120363123456789012@g.us",
        "Hello group"
      );
      expect(messageId).toBe("true_120363@g.us_ABCDEF");
    });

    it("returns null when sendMessage has no id", async () => {
      const sendMessage = jest.fn().mockResolvedValue({});
      const messageId = await sendTextToWhatsapp(
        { sendMessage },
        { groupId: "120363123456789012@g.us", message: "Hi" }
      );
      expect(messageId).toBeNull();
    });
  });

  describe("validateSendTextBody request_id", () => {
    const base = {
      whatsapp_group_id: "120363123456789012@g.us",
      message: "Annonce LivSight",
    };

    it("leaves requestId null when request_id is absent or null", () => {
      expect(validateSendTextBody(base).data.requestId).toBeNull();
      expect(
        validateSendTextBody({ ...base, request_id: null }).data.requestId
      ).toBeNull();
    });

    it("accepts a uuid request_id", () => {
      const result = validateSendTextBody({
        ...base,
        request_id: "3f2b8c1e-9d4a-4b7e-8f21-0a1b2c3d4e5f",
      });
      expect(result.ok).toBe(true);
      expect(result.data.requestId).toBe("3f2b8c1e-9d4a-4b7e-8f21-0a1b2c3d4e5f");
    });

    it("rejects an empty, non-string, too long or unsafe request_id", () => {
      const bad = [
        "",
        "   ",
        12345,
        {},
        "a".repeat(MAX_REQUEST_ID_LENGTH + 1),
        "has space",
        "a/b",
        "../etc",
      ];
      for (const request_id of bad) {
        const result = validateSendTextBody({ ...base, request_id });
        expect(result.ok).toBe(false);
        expect(result.errors.join(" ")).toMatch(/request_id/);
      }
    });
  });

  describe("isAmbiguousSendError", () => {
    it("treats puppeteer timeouts and lost-page errors as ambiguous", () => {
      const timeout = new Error("Runtime.callFunctionOn timed out.");
      timeout.name = "ProtocolError";
      const named = new Error("waiting failed");
      named.name = "TimeoutError";
      const ambiguous = [
        timeout,
        named,
        new Error("Protocol error (Runtime.callFunctionOn): Target closed."),
        new Error("Protocol error (Runtime.callFunctionOn): Session closed. Most likely the page has been closed."),
        new Error("Execution context was destroyed, most likely because of a navigation."),
        new Error("Navigating frame was detached"),
        new Error("Timeout exceeded while waiting"),
      ];
      for (const err of ambiguous) {
        expect(isAmbiguousSendError(err)).toBe(true);
      }
    });

    it("treats ordinary send errors as not ambiguous", () => {
      expect(isAmbiguousSendError(new Error("Evaluation failed: r"))).toBe(false);
      expect(isAmbiguousSendError(new Error("wid error: invalid wid"))).toBe(false);
      expect(isAmbiguousSendError(null)).toBe(false);
      expect(isAmbiguousSendError(undefined)).toBe(false);
    });
  });

  describe("verifyInternalToken timing-safe compare", () => {
    const crypto = require("crypto");

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("compares sha256 digests with crypto.timingSafeEqual", () => {
      const spy = jest.spyOn(crypto, "timingSafeEqual");

      expect(verifyInternalToken("secret", "secret")).toEqual({ ok: true });

      expect(spy).toHaveBeenCalledTimes(1);
      const [a, b] = spy.mock.calls[0];
      expect(a).toHaveLength(32);
      expect(b).toHaveLength(32);
    });

    it("rejects a token of a different length without throwing", () => {
      expect(verifyInternalToken("s", "secret")).toEqual({
        ok: false,
        reason: "invalid",
      });
      expect(verifyInternalToken("secret-and-more", "secret")).toEqual({
        ok: false,
        reason: "invalid",
      });
    });

    it("rejects a same-length wrong token", () => {
      expect(verifyInternalToken("secreT", "secret")).toEqual({
        ok: false,
        reason: "invalid",
      });
    });

    it("returns missing before any compare when the header is absent", () => {
      const spy = jest.spyOn(crypto, "timingSafeEqual");
      expect(verifyInternalToken("", "secret")).toEqual({
        ok: false,
        reason: "missing",
      });
      expect(spy).not.toHaveBeenCalled();
    });

    it("still trims surrounding whitespace on the header", () => {
      expect(verifyInternalToken("  secret  ", "secret")).toEqual({ ok: true });
    });
  });

  describe("publicSendFailureMessage", () => {
    const { publicSendFailureMessage } = require("../../lib/botOutboundDocument");

    it("returns the fixed fallback for an ordinary error", () => {
      expect(
        publicSendFailureMessage(
          new Error("Evaluation failed at 237690000000"),
          "Failed to send text via WhatsApp"
        )
      ).toBe("Failed to send text via WhatsApp");
    });

    it("returns a number-free message for not_on_whatsapp", () => {
      const err = new Error("Phone number is not registered on WhatsApp: 237690000000@c.us");
      err.code = "not_on_whatsapp";
      expect(publicSendFailureMessage(err, "fallback")).toBe(
        "Phone number is not registered on WhatsApp"
      );
    });
  });
});

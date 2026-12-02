"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { startBotHealthServer } = require("../../lib/botHealthServer");
const issueReminderIdempotency = require("../../lib/issueReminderIdempotency");
const {
  createSendTextLedger,
  LedgerUnavailableError,
} = require("../../lib/sendTextLedger");

describe("botHealthServer", () => {
  let serverInfo;

  afterEach((done) => {
    if (serverInfo?.server) {
      serverInfo.server.close(done);
    } else {
      done();
    }
    delete process.env.BOT_HEALTH_PORT;
    delete process.env.BOT_HEALTH_BIND;
  });

  function get(path, port) {
    return new Promise((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}${path}`, (res) => {
          let data = "";
          res.on("data", (chunk) => {
            data += chunk;
          });
          res.on("end", () => {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          });
        })
        .on("error", reject);
    });
  }

  function post(path, port, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            ...headers,
          },
        },
        (res) => {
          let data = "";
          res.on("data", (chunk) => {
            data += chunk;
          });
          res.on("end", () => {
            resolve({
              status: res.statusCode,
              body: data ? JSON.parse(data) : {},
            });
          });
        }
      );
      req.on("error", reject);
      req.write(payload);
      req.end();
    });
  }

  it("returns 503 when bot is not ready", async () => {
    process.env.BOT_HEALTH_PORT = "37655";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: false, state: null, clientReady: false }),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));
    const res = await get("/health", serverInfo.port);
    expect(res.status).toBe(503);
    expect(res.body.ok).toBe(false);
  });

  it("returns 200 when bot is ready", async () => {
    process.env.BOT_HEALTH_PORT = "37656";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({
        ready: true,
        state: "CONNECTED",
        clientReady: true,
        coreApiOk: true,
        coreApiError: null,
        coreApiSkipped: false,
      }),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));
    const res = await get("/health", serverInfo.port);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.whatsappState).toBe("CONNECTED");
    expect(res.body.coreApiOk).toBe(true);
    expect(res.body.metrics).toBeDefined();
    expect(res.body.metrics.ordersOk).toBeDefined();
  });

  it("returns metrics on /metrics path", async () => {
    process.env.BOT_HEALTH_PORT = "37658";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({
        ready: true,
        state: "CONNECTED",
        clientReady: true,
        coreApiOk: true,
        metrics: { ordersOk: 5, ordersFailed: 0 },
      }),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));
    const res = await get("/metrics", serverInfo.port);
    expect(res.status).toBe(200);
    expect(res.body.metrics.ordersOk).toBe(5);
  });

  it("POST /internal/send-document sends PDF when authorized and bot ready", async () => {
    process.env.BOT_HEALTH_PORT = "37659";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    const sendDocument = jest.fn().mockResolvedValue(undefined);
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true, clientReady: true }),
      internalToken: "test-secret",
      outboundEnabled: true,
      sendDocument,
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-document",
      serverInfo.port,
      {
        whatsapp_group_id: "120363123456789012@g.us",
        filename: "rapport.pdf",
        pdf_base64: Buffer.from("%PDF-1.4").toString("base64"),
        caption: "Test",
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(true);
    expect(sendDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: "120363123456789012@g.us",
        filename: "rapport.pdf",
      })
    );
  });

  it("POST /internal/send-document returns 401 without token", async () => {
    process.env.BOT_HEALTH_PORT = "37660";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true }),
      internalToken: "test-secret",
      sendDocument: jest.fn(),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post("/internal/send-document", serverInfo.port, {
      whatsapp_group_id: "120363123456789012@g.us",
      filename: "rapport.pdf",
      pdf_base64: "abc",
    });

    expect(res.status).toBe(401);
  });

  it("POST /internal/send-document returns 503 when bot not ready", async () => {
    process.env.BOT_HEALTH_PORT = "37661";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: false }),
      internalToken: "test-secret",
      sendDocument: jest.fn(),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-document",
      serverInfo.port,
      {
        whatsapp_group_id: "120363123456789012@g.us",
        filename: "rapport.pdf",
        pdf_base64: "abc",
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(503);
    expect(res.body.error).toBe("bot_not_ready");
  });

  it("POST /internal/send-document-dm sends PDF DM when authorized and bot ready", async () => {
    process.env.BOT_HEALTH_PORT = "37662";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    const sendDocumentDm = jest.fn().mockResolvedValue("true_237693663641@c.us_XYZ");
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true, clientReady: true }),
      internalToken: "test-secret",
      outboundEnabled: true,
      sendDocumentDm,
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-document-dm",
      serverInfo.port,
      {
        recipient_phone: "693663641",
        filename: "bulletin.pdf",
        pdf_base64: Buffer.from("%PDF-1.4").toString("base64"),
        caption: "Bulletin de paie",
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(true);
    expect(res.body.recipient).toBe("237693663641@c.us");
    expect(res.body.message_id).toBe("true_237693663641@c.us_XYZ");
    expect(sendDocumentDm).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "237693663641@c.us",
        filename: "bulletin.pdf",
      })
    );
  });

  it("POST /internal/send-document-dm returns 401 without token", async () => {
    process.env.BOT_HEALTH_PORT = "37663";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true }),
      internalToken: "test-secret",
      outboundEnabled: true,
      sendDocumentDm: jest.fn(),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post("/internal/send-document-dm", serverInfo.port, {
      recipient_phone: "237690123456",
      filename: "bulletin.pdf",
      pdf_base64: "abc",
    });

    expect(res.status).toBe(401);
  });

  it("POST /internal/send-document-dm returns 400 on validation error", async () => {
    process.env.BOT_HEALTH_PORT = "37664";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true }),
      internalToken: "test-secret",
      outboundEnabled: true,
      sendDocumentDm: jest.fn(),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-document-dm",
      serverInfo.port,
      {
        recipient_phone: "237690123456",
        filename: "bulletin.txt",
        pdf_base64: "abc",
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("validation_error");
  });

  it("POST /internal/send-text-dm sends text when authorized", async () => {
    process.env.BOT_HEALTH_PORT = "37665";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    const sendTextDm = jest.fn().mockResolvedValue("true_msg");
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true }),
      internalToken: "test-secret",
      outboundEnabled: true,
      sendTextDm,
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-text-dm",
      serverInfo.port,
      {
        recipient_phone: "693663641",
        message: "Voici votre bulletin",
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(true);
    expect(sendTextDm).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "237693663641@c.us",
        message: "Voici votre bulletin",
      })
    );
  });

  it("returns 503 when WhatsApp is up but Core API auth failed", async () => {
    process.env.BOT_HEALTH_PORT = "37657";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({
        ready: false,
        state: "CONNECTED",
        clientReady: true,
        coreApiOk: false,
        coreApiError: "Core API auth failed (401)",
        coreApiSkipped: false,
      }),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));
    const res = await get("/health", serverInfo.port);
    expect(res.status).toBe(503);
    expect(res.body.ok).toBe(false);
    expect(res.body.coreApiOk).toBe(false);
    expect(res.body.coreApiError).toMatch(/401/);
  });

  it("POST /internal/send-text sends message when authorized and bot ready", async () => {
    process.env.BOT_HEALTH_PORT = "37662";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    const sendText = jest.fn().mockResolvedValue("true_120363@g.us_ABC");
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true, clientReady: true }),
      internalToken: "test-secret",
      outboundEnabled: true,
      sendText,
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-text",
      serverInfo.port,
      {
        whatsapp_group_id: "120363123456789012@g.us",
        message: "Annonce LivSight",
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.sent).toBe(true);
    expect(res.body.whatsapp_group_id).toBe("120363123456789012@g.us");
    expect(res.body.message_id).toBe("true_120363@g.us_ABC");
    expect(sendText).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: "120363123456789012@g.us",
        message: "Annonce LivSight",
      })
    );
  });

  it("POST /internal/send-text returns 401 without token", async () => {
    process.env.BOT_HEALTH_PORT = "37663";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true }),
      internalToken: "test-secret",
      sendText: jest.fn(),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post("/internal/send-text", serverInfo.port, {
      whatsapp_group_id: "120363123456789012@g.us",
      message: "Hello",
    });

    expect(res.status).toBe(401);
  });

  it("POST /internal/send-text returns 400 for empty message", async () => {
    process.env.BOT_HEALTH_PORT = "37664";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true }),
      internalToken: "test-secret",
      sendText: jest.fn(),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-text",
      serverInfo.port,
      {
        whatsapp_group_id: "120363123456789012@g.us",
        message: "   ",
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("validation_error");
  });

  it("POST /internal/send-text returns 503 when bot not ready", async () => {
    process.env.BOT_HEALTH_PORT = "37665";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: false }),
      internalToken: "test-secret",
      sendText: jest.fn(),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-text",
      serverInfo.port,
      {
        whatsapp_group_id: "120363123456789012@g.us",
        message: "Hello",
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(503);
    expect(res.body.error).toBe("bot_not_ready");
    expect(res.body.message).toBe("WhatsApp client is not ready");
  });

  it("POST /internal/send-text returns 502 when send fails", async () => {
    process.env.BOT_HEALTH_PORT = "37666";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    const sendText = jest.fn().mockRejectedValue(new Error("group not found"));
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true }),
      internalToken: "test-secret",
      sendText,
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-text",
      serverInfo.port,
      {
        whatsapp_group_id: "120363123456789012@g.us",
        message: "Hello",
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(502);
    expect(res.body.error).toBe("send_failed");
    // LIV-221: the raw err.message is logged on the bot, never returned.
    expect(res.body.message).toBe("Failed to send text via WhatsApp");
    expect(res.body.message).not.toMatch(/group not found/);
  });

  it("POST /internal/send-text dry_run skips sendText", async () => {
    process.env.BOT_HEALTH_PORT = "37667";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    const sendText = jest.fn();
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true }),
      internalToken: "test-secret",
      sendText,
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/send-text",
      serverInfo.port,
      {
        whatsapp_group_id: "120363123456789012@g.us",
        message: "Preview only",
        dry_run: true,
      },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(true);
    expect(res.body.message_id).toBeNull();
    expect(sendText).not.toHaveBeenCalled();
  });

  it("POST /internal/reorganize-delivery-message returns reorganized text", async () => {
    process.env.BOT_HEALTH_PORT = "37668";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    const reorganizeDeliveryMessage = jest.fn().mockResolvedValue({
      ok: true,
      reorganized_text: "694397546\nMessassi\nPack homme\n6000",
    });
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: false }),
      internalToken: "test-secret",
      reorganizeDeliveryMessage,
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post(
      "/internal/reorganize-delivery-message",
      serverInfo.port,
      { text: "messy paste" },
      { "X-Bot-Internal-Token": "test-secret" }
    );

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.reorganized_text).toContain("694397546");
    expect(res.body.via_ai).toBe(true);
    expect(reorganizeDeliveryMessage).toHaveBeenCalledWith("messy paste");
  });

  it("POST /internal/reorganize-delivery-message returns 401 without token", async () => {
    process.env.BOT_HEALTH_PORT = "37669";
    process.env.BOT_HEALTH_BIND = "127.0.0.1";
    serverInfo = startBotHealthServer({
      getStatus: async () => ({ ready: true }),
      internalToken: "test-secret",
      reorganizeDeliveryMessage: jest.fn(),
    });
    await new Promise((resolve) => serverInfo.server.once("listening", resolve));

    const res = await post("/internal/reorganize-delivery-message", serverInfo.port, {
      text: "hello",
    });
    expect(res.status).toBe(401);
  });

  describe("POST /internal/issue-reminders/send", () => {
    let tmpDir;
    let tmpFile;

    const reminderBody = {
      issueId: 42,
      type: "created",
      recipientPhone: "+237690123456",
      title: "Faire l inventaire",
      priority: "high",
      dueDate: "2026-09-26T18:00:00+01:00",
      assignedBy: "Eric",
      idempotencyKey: "issue:42:created:v1",
    };

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "issue-rem-health-"));
      tmpFile = path.join(tmpDir, "sent.json");
      process.env.ISSUE_REMINDER_IDEMPOTENCY_FILE = tmpFile;
      issueReminderIdempotency.resetForTests();
    });

    afterEach(() => {
      delete process.env.ISSUE_REMINDER_IDEMPOTENCY_FILE;
      fs.rmSync(tmpDir, { recursive: true, force: true });
      issueReminderIdempotency.resetForTests();
    });

    it("sends when authorized and bot ready", async () => {
      process.env.BOT_HEALTH_PORT = "37670";
      process.env.BOT_HEALTH_BIND = "127.0.0.1";
      const sendIssueReminder = jest.fn().mockResolvedValue("true_237690123456@c.us_XYZ");
      serverInfo = startBotHealthServer({
        getStatus: async () => ({ ready: true, clientReady: true }),
        internalToken: "test-secret",
        outboundEnabled: true,
        sendIssueReminder,
      });
      await new Promise((resolve) => serverInfo.server.once("listening", resolve));

      const res = await post(
        "/internal/issue-reminders/send",
        serverInfo.port,
        reminderBody,
        { "X-Bot-Internal-Token": "test-secret" }
      );

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.issueId).toBe(42);
      expect(res.body.type).toBe("created");
      expect(res.body.recipient).toBe("237690123456@c.us");
      expect(res.body.message_id).toBe("true_237690123456@c.us_XYZ");
      expect(sendIssueReminder).toHaveBeenCalledWith(
        expect.objectContaining({
          chatId: "237690123456@c.us",
          message: expect.stringContaining("Nouvelle mission"),
        })
      );
    });

    it("returns 401 without token", async () => {
      process.env.BOT_HEALTH_PORT = "37671";
      process.env.BOT_HEALTH_BIND = "127.0.0.1";
      serverInfo = startBotHealthServer({
        getStatus: async () => ({ ready: true }),
        internalToken: "test-secret",
        sendIssueReminder: jest.fn(),
      });
      await new Promise((resolve) => serverInfo.server.once("listening", resolve));

      const res = await post(
        "/internal/issue-reminders/send",
        serverInfo.port,
        reminderBody
      );
      expect(res.status).toBe(401);
    });

    it("returns 400 when idempotencyKey missing", async () => {
      process.env.BOT_HEALTH_PORT = "37672";
      process.env.BOT_HEALTH_BIND = "127.0.0.1";
      serverInfo = startBotHealthServer({
        getStatus: async () => ({ ready: true }),
        internalToken: "test-secret",
        sendIssueReminder: jest.fn(),
      });
      await new Promise((resolve) => serverInfo.server.once("listening", resolve));

      const { idempotencyKey, ...rest } = reminderBody;
      const res = await post(
        "/internal/issue-reminders/send",
        serverInfo.port,
        rest,
        { "X-Bot-Internal-Token": "test-secret" }
      );
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("validation_error");
    });

    it("dry_run skips send and does not mark idempotency", async () => {
      process.env.BOT_HEALTH_PORT = "37673";
      process.env.BOT_HEALTH_BIND = "127.0.0.1";
      const sendIssueReminder = jest.fn();
      serverInfo = startBotHealthServer({
        getStatus: async () => ({ ready: true }),
        internalToken: "test-secret",
        sendIssueReminder,
      });
      await new Promise((resolve) => serverInfo.server.once("listening", resolve));

      const res = await post(
        "/internal/issue-reminders/send",
        serverInfo.port,
        { ...reminderBody, dry_run: true },
        { "X-Bot-Internal-Token": "test-secret" }
      );

      expect(res.status).toBe(200);
      expect(res.body.dry_run).toBe(true);
      expect(res.body.message_id).toBeNull();
      expect(sendIssueReminder).not.toHaveBeenCalled();
      expect(issueReminderIdempotency.isSent(reminderBody.idempotencyKey)).toBe(
        false
      );
    });

    it("returns 409 on duplicate idempotencyKey", async () => {
      process.env.BOT_HEALTH_PORT = "37674";
      process.env.BOT_HEALTH_BIND = "127.0.0.1";
      const sendIssueReminder = jest.fn().mockResolvedValue("msg-1");
      serverInfo = startBotHealthServer({
        getStatus: async () => ({ ready: true }),
        internalToken: "test-secret",
        sendIssueReminder,
      });
      await new Promise((resolve) => serverInfo.server.once("listening", resolve));

      const first = await post(
        "/internal/issue-reminders/send",
        serverInfo.port,
        reminderBody,
        { "X-Bot-Internal-Token": "test-secret" }
      );
      expect(first.status).toBe(200);

      const second = await post(
        "/internal/issue-reminders/send",
        serverInfo.port,
        reminderBody,
        { "X-Bot-Internal-Token": "test-secret" }
      );
      expect(second.status).toBe(409);
      expect(second.body.error).toBe("duplicate");
      expect(sendIssueReminder).toHaveBeenCalledTimes(1);
    });

    it("releases idempotency key when send fails so Core can retry", async () => {
      process.env.BOT_HEALTH_PORT = "37675";
      process.env.BOT_HEALTH_BIND = "127.0.0.1";
      const sendIssueReminder = jest
        .fn()
        .mockRejectedValueOnce(new Error("wa down"))
        .mockResolvedValueOnce("msg-ok");
      serverInfo = startBotHealthServer({
        getStatus: async () => ({ ready: true }),
        internalToken: "test-secret",
        sendIssueReminder,
      });
      await new Promise((resolve) => serverInfo.server.once("listening", resolve));

      const fail = await post(
        "/internal/issue-reminders/send",
        serverInfo.port,
        reminderBody,
        { "X-Bot-Internal-Token": "test-secret" }
      );
      expect(fail.status).toBe(502);

      const retry = await post(
        "/internal/issue-reminders/send",
        serverInfo.port,
        reminderBody,
        { "X-Bot-Internal-Token": "test-secret" }
      );
      expect(retry.status).toBe(200);
      expect(retry.body.message_id).toBe("msg-ok");
    });
  });

  describe("POST /internal/send-text with request_id", () => {
    const GROUP = "120363123456789012@g.us";
    const TOKEN = { "X-Bot-Internal-Token": "test-secret" };
    let dir;
    let ledgerFile;
    let nextPort = 37700;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "send-text-http-"));
      ledgerFile = path.join(dir, "ledger.json");
    });

    afterEach(() => {
      jest.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    async function start(options) {
      nextPort += 1;
      process.env.BOT_HEALTH_PORT = String(nextPort);
      process.env.BOT_HEALTH_BIND = "127.0.0.1";
      serverInfo = startBotHealthServer({
        getStatus: async () => ({ ready: true, clientReady: true }),
        internalToken: "test-secret",
        outboundEnabled: true,
        ...options,
      });
      await new Promise((resolve) =>
        serverInfo.server.once("listening", resolve)
      );
      return serverInfo.port;
    }

    function stop() {
      return new Promise((resolve) => {
        serverInfo.server.close(() => {
          serverInfo = null;
          resolve();
        });
      });
    }

    function send(port, body) {
      return post(
        "/internal/send-text",
        port,
        { whatsapp_group_id: GROUP, message: "Colis livré", ...body },
        TOKEN
      );
    }

    it("sends once, returns the message id and records sent", async () => {
      const sendText = jest.fn().mockResolvedValue("true_120363@g.us_ABC");
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      const port = await start({ sendText, sendTextLedger: ledger });

      const res = await send(port, { request_id: "req-1" });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        sent: true,
        whatsapp_group_id: GROUP,
        message_id: "true_120363@g.us_ABC",
        request_id: "req-1",
        replayed: false,
      });
      expect(sendText).toHaveBeenCalledTimes(1);
      expect(ledger.get("req-1")).toEqual({
        status: "sent",
        messageId: "true_120363@g.us_ABC",
        error: null,
      });
    });

    it("records started before sendText is called", async () => {
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      let statusDuringSend = null;
      const sendText = jest.fn(async () => {
        statusDuringSend = JSON.parse(fs.readFileSync(ledgerFile, "utf8"))
          .entries["req-1"].status;
        return "id-1";
      });
      const port = await start({ sendText, sendTextLedger: ledger });

      await send(port, { request_id: "req-1" });

      expect(statusDuringSend).toBe("started");
    });

    it("replays a sent id: one sendMessage, same message id both times", async () => {
      const sendText = jest.fn().mockResolvedValue("true_120363@g.us_ABC");
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      const port = await start({ sendText, sendTextLedger: ledger });

      const first = await send(port, { request_id: "req-1" });
      const second = await send(port, { request_id: "req-1" });

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.body.message_id).toBe(first.body.message_id);
      expect(second.body.replayed).toBe(true);
      expect(sendText).toHaveBeenCalledTimes(1);
    });

    it("still replays the same id after a restart with a new ledger instance", async () => {
      const sendText = jest.fn().mockResolvedValue("true_120363@g.us_ABC");
      let port = await start({
        sendText,
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });
      await send(port, { request_id: "req-1" });
      await stop();

      const sendTextAfterRestart = jest.fn().mockResolvedValue("other-id");
      port = await start({
        sendText: sendTextAfterRestart,
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });
      const res = await send(port, { request_id: "req-1" });

      expect(res.status).toBe(200);
      expect(res.body.message_id).toBe("true_120363@g.us_ABC");
      expect(res.body.replayed).toBe(true);
      expect(sendTextAfterRestart).not.toHaveBeenCalled();
    });

    it("returns 409 send_started for an id left started, and does not send", async () => {
      const crashed = createSendTextLedger({ filePath: ledgerFile });
      crashed.begin("req-1"); // process died before sent was written

      const sendText = jest.fn().mockResolvedValue("id-1");
      const port = await start({
        sendText,
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });
      const res = await send(port, { request_id: "req-1" });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toBe("send_started");
      expect(res.body.request_id).toBe("req-1");
      expect(sendText).not.toHaveBeenCalled();
    });

    it("sends once for two concurrent POSTs with the same id; the second gets 409", async () => {
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const sendText = jest.fn(async () => {
        await gate;
        return "id-1";
      });
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      const port = await start({ sendText, sendTextLedger: ledger });

      const firstPending = send(port, { request_id: "req-1" });
      // Wait until the first request is inside sendText.
      while (sendText.mock.calls.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const second = await send(port, { request_id: "req-1" });
      release();
      const first = await firstPending;

      expect(second.status).toBe(409);
      expect(second.body.error).toBe("send_started");
      expect(first.status).toBe(200);
      expect(sendText).toHaveBeenCalledTimes(1);
    });

    it("records failed on an ordinary send error and lets the backend retry the same id", async () => {
      const sendText = jest
        .fn()
        .mockRejectedValueOnce(new Error("Evaluation failed: secret 237690000000"))
        .mockResolvedValue("id-2");
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      const port = await start({ sendText, sendTextLedger: ledger });
      jest.spyOn(console, "log").mockImplementation(() => {});

      const failed = await send(port, { request_id: "req-1" });

      expect(failed.status).toBe(502);
      expect(failed.body.error).toBe("send_failed");
      expect(failed.body.request_id).toBe("req-1");
      expect(JSON.stringify(failed.body)).not.toContain("237690000000");
      expect(ledger.get("req-1")).toEqual({
        status: "failed",
        messageId: null,
        error: "send_failed",
      });

      const retried = await send(port, { request_id: "req-1" });

      expect(retried.status).toBe(200);
      expect(retried.body.message_id).toBe("id-2");
      expect(retried.body.replayed).toBe(false);
      expect(sendText).toHaveBeenCalledTimes(2);
    });

    it("does not retry inside the handler when a send fails", async () => {
      const sendText = jest.fn().mockRejectedValue(new Error("boom"));
      const port = await start({
        sendText,
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });
      jest.spyOn(console, "log").mockImplementation(() => {});

      await send(port, { request_id: "req-1" });

      expect(sendText).toHaveBeenCalledTimes(1);
    });

    it("leaves the row started and returns 504 send_unconfirmed on a timeout-type error", async () => {
      const timeout = new Error("Runtime.callFunctionOn timed out. secret-detail");
      timeout.name = "ProtocolError";
      const sendText = jest.fn().mockRejectedValue(timeout);
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      const port = await start({ sendText, sendTextLedger: ledger });
      jest.spyOn(console, "log").mockImplementation(() => {});

      const res = await send(port, { request_id: "req-1" });

      expect(res.status).toBe(504);
      expect(res.body.error).toBe("send_unconfirmed");
      expect(res.body.request_id).toBe("req-1");
      expect(JSON.stringify(res.body)).not.toContain("secret-detail");
      expect(ledger.get("req-1").status).toBe("started");

      const again = await send(port, { request_id: "req-1" });
      expect(again.status).toBe(409);
      expect(sendText).toHaveBeenCalledTimes(1);
    });

    it("returns 503 bot_not_ready and writes nothing when the bot is not ready", async () => {
      const sendText = jest.fn();
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      const port = await start({
        getStatus: async () => ({ ready: false, clientReady: false }),
        sendText,
        sendTextLedger: ledger,
      });

      const res = await send(port, { request_id: "req-1" });

      expect(res.status).toBe(503);
      expect(res.body.error).toBe("bot_not_ready");
      expect(ledger.get("req-1")).toBeNull();
      expect(fs.existsSync(ledgerFile)).toBe(false);
      expect(sendText).not.toHaveBeenCalled();
    });

    it("dry_run with a request_id returns 200 and writes nothing", async () => {
      const sendText = jest.fn();
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      const port = await start({ sendText, sendTextLedger: ledger });

      const res = await send(port, { request_id: "req-1", dry_run: true });

      expect(res.status).toBe(200);
      expect(res.body.dry_run).toBe(true);
      expect(ledger.get("req-1")).toBeNull();
      expect(sendText).not.toHaveBeenCalled();
    });

    it("keeps the legacy body working and does not touch the ledger", async () => {
      const sendText = jest.fn().mockResolvedValue("true_120363@g.us_ABC");
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      const begin = jest.spyOn(ledger, "begin");
      const port = await start({ sendText, sendTextLedger: ledger });

      const res = await send(port, {});

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        sent: true,
        whatsapp_group_id: GROUP,
        message_id: "true_120363@g.us_ABC",
      });
      expect(begin).not.toHaveBeenCalled();
      expect(fs.existsSync(ledgerFile)).toBe(false);
    });

    it("returns 400 validation_error for an invalid request_id and does not send", async () => {
      const sendText = jest.fn();
      const port = await start({
        sendText,
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });

      const res = await send(port, { request_id: "bad id/../x" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("validation_error");
      expect(sendText).not.toHaveBeenCalled();
    });

    it("returns 503 ledger_unavailable and does not send when the ledger file is unparsable", async () => {
      fs.writeFileSync(ledgerFile, "{ not json", "utf8");
      jest.spyOn(console, "error").mockImplementation(() => {});
      const sendText = jest.fn();
      const port = await start({
        sendText,
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });

      const res = await send(port, { request_id: "req-1" });

      expect(res.status).toBe(503);
      expect(res.body.error).toBe("ledger_unavailable");
      expect(sendText).not.toHaveBeenCalled();
    });

    it("returns 503 ledger_unavailable and does not send when the started write fails", async () => {
      const sendText = jest.fn();
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      jest.spyOn(ledger, "begin").mockImplementation(() => {
        throw new LedgerUnavailableError("disk full");
      });
      jest.spyOn(console, "error").mockImplementation(() => {});
      const port = await start({ sendText, sendTextLedger: ledger });

      const res = await send(port, { request_id: "req-1" });

      expect(res.status).toBe(503);
      expect(res.body.error).toBe("ledger_unavailable");
      expect(sendText).not.toHaveBeenCalled();
    });

    it("returns 503 ledger_unavailable when no ledger is wired", async () => {
      const sendText = jest.fn();
      const port = await start({ sendText });

      const res = await send(port, { request_id: "req-1" });

      expect(res.status).toBe(503);
      expect(res.body.error).toBe("ledger_unavailable");
      expect(sendText).not.toHaveBeenCalled();
    });
  });

  describe("GET /internal/send-text/by-request/:requestId", () => {
    const GROUP = "120363123456789012@g.us";
    const TOKEN = { "X-Bot-Internal-Token": "test-secret" };
    let dir;
    let ledgerFile;
    let nextPort = 37740;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "send-text-lookup-"));
      ledgerFile = path.join(dir, "ledger.json");
    });

    afterEach(() => {
      jest.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    async function start(options) {
      nextPort += 1;
      process.env.BOT_HEALTH_PORT = String(nextPort);
      process.env.BOT_HEALTH_BIND = "127.0.0.1";
      serverInfo = startBotHealthServer({
        getStatus: async () => ({ ready: true, clientReady: true }),
        internalToken: "test-secret",
        outboundEnabled: true,
        ...options,
      });
      await new Promise((resolve) =>
        serverInfo.server.once("listening", resolve)
      );
      return serverInfo.port;
    }

    function request(method, port, rawPath, headers = TOKEN) {
      return new Promise((resolve, reject) => {
        const req = http.request(
          { hostname: "127.0.0.1", port, path: rawPath, method, headers },
          (res) => {
            let data = "";
            res.on("data", (chunk) => {
              data += chunk;
            });
            res.on("end", () => {
              resolve({
                status: res.statusCode,
                body: data ? JSON.parse(data) : {},
              });
            });
          }
        );
        req.on("error", reject);
        req.end();
      });
    }

    function lookup(port, id, headers = TOKEN) {
      return request(
        "GET",
        port,
        `/internal/send-text/by-request/${id}`,
        headers
      );
    }

    it("returns 200 not_seen for an unknown id, never 404", async () => {
      const port = await start({
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });

      const res = await lookup(port, "never-sent");

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        request_id: "never-sent",
        status: "not_seen",
        message_id: null,
        error: null,
      });
    });

    it("returns started for an id whose send has begun", async () => {
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      ledger.begin("req-1");
      const port = await start({ sendTextLedger: ledger });

      const res = await lookup(port, "req-1");

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        request_id: "req-1",
        status: "started",
        message_id: null,
        error: null,
      });
    });

    it("returns sent with the message id", async () => {
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      ledger.begin("req-1");
      ledger.markSent("req-1", "true_120363@g.us_ABC");
      const port = await start({ sendTextLedger: ledger });

      const res = await lookup(port, "req-1");

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        request_id: "req-1",
        status: "sent",
        message_id: "true_120363@g.us_ABC",
        error: null,
      });
    });

    it("returns failed with the error code", async () => {
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      ledger.begin("req-1");
      ledger.markFailed("req-1", "send_failed");
      const port = await start({ sendTextLedger: ledger });

      const res = await lookup(port, "req-1");

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        request_id: "req-1",
        status: "failed",
        message_id: null,
        error: "send_failed",
      });
    });

    it("returns started, not not_seen, after a kill between send and record", async () => {
      const beforeKill = createSendTextLedger({ filePath: ledgerFile });
      beforeKill.begin("req-1"); // process killed before sent was written

      const port = await start({
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });
      const res = await lookup(port, "req-1");

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("started");
    });

    it("reports the result of a send made through POST /internal/send-text", async () => {
      const sendText = jest.fn().mockResolvedValue("true_120363@g.us_ABC");
      const port = await start({
        sendText,
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });
      await post(
        "/internal/send-text",
        port,
        { whatsapp_group_id: GROUP, message: "Colis livré", request_id: "req-1" },
        TOKEN
      );

      const res = await lookup(port, "req-1");

      expect(res.body.status).toBe("sent");
      expect(res.body.message_id).toBe("true_120363@g.us_ABC");
    });

    it("answers while the bot is not ready", async () => {
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      ledger.begin("req-1");
      ledger.markSent("req-1", "id-1");
      const port = await start({
        getStatus: async () => ({ ready: false, clientReady: false }),
        sendTextLedger: ledger,
      });

      const res = await lookup(port, "req-1");

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("sent");
    });

    it("decodes a URL-encoded id", async () => {
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      ledger.begin("req:1");
      const port = await start({ sendTextLedger: ledger });

      const res = await lookup(port, "req%3A1");

      expect(res.status).toBe(200);
      expect(res.body.request_id).toBe("req:1");
      expect(res.body.status).toBe("started");
    });

    it("ignores a query string", async () => {
      const ledger = createSendTextLedger({ filePath: ledgerFile });
      ledger.begin("req-1");
      const port = await start({ sendTextLedger: ledger });

      const res = await lookup(port, "req-1?trace=1");

      expect(res.status).toBe(200);
      expect(res.body.request_id).toBe("req-1");
      expect(res.body.status).toBe("started");
    });

    it("returns 401 without a token and with a wrong token", async () => {
      const port = await start({
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });

      const missing = await lookup(port, "req-1", {});
      const wrong = await lookup(port, "req-1", {
        "X-Bot-Internal-Token": "nope",
      });

      expect(missing.status).toBe(401);
      expect(missing.body.error).toBe("unauthorized");
      expect(wrong.status).toBe(401);
      expect(wrong.body.error).toBe("unauthorized");
    });

    it("returns 503 not_configured when the bot has no internal token", async () => {
      const port = await start({
        internalToken: null,
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });

      const res = await lookup(port, "req-1");

      expect(res.status).toBe(503);
      expect(res.body.error).toBe("not_configured");
    });

    it("returns 400 validation_error for an invalid id", async () => {
      const port = await start({
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });

      const unsafe = await lookup(port, "bad%20id");
      const tooLong = await lookup(port, "a".repeat(129));
      const empty = await lookup(port, "");
      const badEncoding = await lookup(port, "%E0%A4%A");

      for (const res of [unsafe, tooLong, empty, badEncoding]) {
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("validation_error");
      }
    });

    it("returns 503 ledger_unavailable when the ledger failed to load", async () => {
      fs.writeFileSync(ledgerFile, "{ not json", "utf8");
      jest.spyOn(console, "error").mockImplementation(() => {});
      const port = await start({
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });

      const res = await lookup(port, "req-1");

      expect(res.status).toBe(503);
      expect(res.body.error).toBe("ledger_unavailable");
      expect(res.body.request_id).toBe("req-1");
    });

    it("returns 503 ledger_unavailable when no ledger is wired", async () => {
      const port = await start({});

      const res = await lookup(port, "req-1");

      expect(res.status).toBe(503);
      expect(res.body.error).toBe("ledger_unavailable");
    });

    it("returns 405 for a non-GET method on the lookup path", async () => {
      const port = await start({
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });

      const res = await request(
        "DELETE",
        port,
        "/internal/send-text/by-request/req-1"
      );

      expect(res.status).toBe(405);
      expect(res.body.error).toBe("method_not_allowed");
    });

    it("does not write to the ledger file", async () => {
      const port = await start({
        sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
      });

      await lookup(port, "never-sent");

      expect(fs.existsSync(ledgerFile)).toBe(false);
    });
  });

  describe("LIV-221 Phase 4: health fields, allowlist, sanitized errors", () => {
    const GROUP = "120363123456789012@g.us";
    const OTHER_GROUP = "120363999999999999@g.us";
    const TOKEN = { "X-Bot-Internal-Token": "test-secret" };
    const PDF = Buffer.from("%PDF-1.4").toString("base64");
    const SECRET = "secret-detail 237690000000";
    const prevAllow = process.env.WA_SEND_GROUP_ALLOWLIST;
    let dir;
    let ledgerFile;
    let nextPort = 37780;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "send-phase4-"));
      ledgerFile = path.join(dir, "ledger.json");
      process.env.ISSUE_REMINDER_IDEMPOTENCY_FILE = path.join(
        dir,
        "issue-reminders.json"
      );
      issueReminderIdempotency.resetForTests();
    });

    afterEach(() => {
      jest.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
      if (prevAllow === undefined) delete process.env.WA_SEND_GROUP_ALLOWLIST;
      else process.env.WA_SEND_GROUP_ALLOWLIST = prevAllow;
      delete process.env.ISSUE_REMINDER_IDEMPOTENCY_FILE;
      issueReminderIdempotency.resetForTests();
    });

    async function start(options) {
      nextPort += 1;
      process.env.BOT_HEALTH_PORT = String(nextPort);
      process.env.BOT_HEALTH_BIND = "127.0.0.1";
      serverInfo = startBotHealthServer({
        getStatus: async () => ({ ready: true, clientReady: true }),
        internalToken: "test-secret",
        outboundEnabled: true,
        ...options,
      });
      await new Promise((resolve) =>
        serverInfo.server.once("listening", resolve)
      );
      return serverInfo.port;
    }

    describe("/health", () => {
      it("returns lastReadyAt and sendLockDepth", async () => {
        const port = await start({
          getStatus: async () => ({
            ready: true,
            clientReady: true,
            lastReadyAt: "2026-12-01T10:00:00.000Z",
          }),
        });

        const res = await get("/health", port);

        expect(res.status).toBe(200);
        expect(res.body.lastReadyAt).toBe("2026-12-01T10:00:00.000Z");
        expect(res.body.sendLockDepth).toBe(0);
      });

      it("keeps lastReadyAt when ready has dropped, and null when never ready", async () => {
        let port = await start({
          getStatus: async () => ({
            ready: false,
            clientReady: false,
            lastReadyAt: "2026-12-01T10:00:00.000Z",
          }),
        });
        const dropped = await get("/health", port);
        expect(dropped.status).toBe(503);
        expect(dropped.body.ready).toBe(false);
        expect(dropped.body.lastReadyAt).toBe("2026-12-01T10:00:00.000Z");
        expect(dropped.body.sendLockDepth).toBe(0);

        await new Promise((resolve) => serverInfo.server.close(resolve));
        port = await start({
          getStatus: async () => ({ ready: false, clientReady: false }),
        });
        const never = await get("/health", port);
        expect(never.body.lastReadyAt).toBeNull();
      });

      it("reports the send lock depth while a send is in flight", async () => {
        const { withSendLock } = require("../../lib/waSendLock");
        let release;
        const held = withSendLock(
          () =>
            new Promise((resolve) => {
              release = resolve;
            })
        );
        const port = await start({});

        const during = await get("/health", port);
        release();
        await held;
        const after = await get("/health", port);

        expect(during.body.sendLockDepth).toBe(1);
        expect(after.body.sendLockDepth).toBe(0);
      });
    });

    describe("group allowlist", () => {
      it("refuses send-text to an unlisted group with 400 and writes no ledger row", async () => {
        process.env.WA_SEND_GROUP_ALLOWLIST = GROUP;
        const sendText = jest.fn();
        const ledger = createSendTextLedger({ filePath: ledgerFile });
        const port = await start({ sendText, sendTextLedger: ledger });

        const res = await post(
          "/internal/send-text",
          port,
          { whatsapp_group_id: OTHER_GROUP, message: "Hi", request_id: "req-1" },
          TOKEN
        );

        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toBe("group_not_allowed");
        expect(sendText).not.toHaveBeenCalled();
        expect(ledger.get("req-1")).toBeNull();
        expect(fs.existsSync(ledgerFile)).toBe(false);
      });

      it("refuses the legacy body and a dry run to an unlisted group", async () => {
        process.env.WA_SEND_GROUP_ALLOWLIST = GROUP;
        const sendText = jest.fn();
        const port = await start({ sendText });

        const legacy = await post(
          "/internal/send-text",
          port,
          { whatsapp_group_id: OTHER_GROUP, message: "Hi" },
          TOKEN
        );
        const dryRun = await post(
          "/internal/send-text",
          port,
          { whatsapp_group_id: OTHER_GROUP, message: "Hi", dry_run: true },
          TOKEN
        );

        expect(legacy.status).toBe(400);
        expect(legacy.body.error).toBe("group_not_allowed");
        expect(dryRun.status).toBe(400);
        expect(dryRun.body.error).toBe("group_not_allowed");
        expect(sendText).not.toHaveBeenCalled();
      });

      it("allows send-text to a listed group", async () => {
        process.env.WA_SEND_GROUP_ALLOWLIST = `${GROUP},120363000000000000@g.us`;
        const sendText = jest.fn().mockResolvedValue("id-1");
        const port = await start({
          sendText,
          sendTextLedger: createSendTextLedger({ filePath: ledgerFile }),
        });

        const res = await post(
          "/internal/send-text",
          port,
          { whatsapp_group_id: GROUP, message: "Hi", request_id: "req-1" },
          TOKEN
        );

        expect(res.status).toBe(200);
        expect(sendText).toHaveBeenCalledTimes(1);
      });

      it("does not filter a direct message", async () => {
        process.env.WA_SEND_GROUP_ALLOWLIST = GROUP;
        const sendTextDm = jest.fn().mockResolvedValue("dm-1");
        const port = await start({ sendTextDm });

        const res = await post(
          "/internal/send-text-dm",
          port,
          { recipient_phone: "237693663641", message: "Voici votre bulletin" },
          TOKEN
        );

        expect(res.status).toBe(200);
        expect(sendTextDm).toHaveBeenCalledTimes(1);
      });

      it("refuses send-document to an unlisted group with 400, not 200", async () => {
        process.env.WA_SEND_GROUP_ALLOWLIST = GROUP;
        const sendDocument = jest.fn();
        const port = await start({ sendDocument });

        const res = await post(
          "/internal/send-document",
          port,
          { whatsapp_group_id: OTHER_GROUP, filename: "r.pdf", pdf_base64: PDF },
          TOKEN
        );

        expect(res.status).toBe(400);
        expect(res.body.error).toBe("group_not_allowed");
        expect(sendDocument).not.toHaveBeenCalled();
      });

      it("maps a group_not_allowed error thrown by the send wrapper to 400", async () => {
        const { GroupNotAllowedError } = require("../../lib/waSendAllowlist");
        const sendDocument = jest
          .fn()
          .mockRejectedValue(new GroupNotAllowedError(OTHER_GROUP));
        const sendText = jest
          .fn()
          .mockRejectedValue(new GroupNotAllowedError(OTHER_GROUP));
        const port = await start({ sendDocument, sendText });
        jest.spyOn(console, "log").mockImplementation(() => {});

        const doc = await post(
          "/internal/send-document",
          port,
          { whatsapp_group_id: OTHER_GROUP, filename: "r.pdf", pdf_base64: PDF },
          TOKEN
        );
        const text = await post(
          "/internal/send-text",
          port,
          { whatsapp_group_id: OTHER_GROUP, message: "Hi" },
          TOKEN
        );

        expect(doc.status).toBe(400);
        expect(doc.body.error).toBe("group_not_allowed");
        expect(text.status).toBe(400);
        expect(text.body.error).toBe("group_not_allowed");
      });

      it("has no restriction when the allowlist is empty", async () => {
        process.env.WA_SEND_GROUP_ALLOWLIST = "";
        const sendText = jest.fn().mockResolvedValue("id-1");
        const port = await start({ sendText });

        const res = await post(
          "/internal/send-text",
          port,
          { whatsapp_group_id: OTHER_GROUP, message: "Hi" },
          TOKEN
        );

        expect(res.status).toBe(200);
      });
    });

    describe("token and sanitized errors", () => {
      it("returns 401 for a wrong token", async () => {
        const sendText = jest.fn();
        const port = await start({ sendText });

        const res = await post(
          "/internal/send-text",
          port,
          { whatsapp_group_id: GROUP, message: "Hi" },
          { "X-Bot-Internal-Token": "wrong-secret" }
        );

        expect(res.status).toBe(401);
        expect(res.body.error).toBe("unauthorized");
        expect(sendText).not.toHaveBeenCalled();
      });

      it("does not echo err.message from any send endpoint", async () => {
        const boom = () => jest.fn().mockRejectedValue(new Error(SECRET));
        const port = await start({
          sendText: boom(),
          sendTextDm: boom(),
          sendDocument: boom(),
          sendDocumentDm: boom(),
          sendIssueReminder: boom(),
        });
        jest.spyOn(console, "log").mockImplementation(() => {});

        const responses = [
          await post(
            "/internal/send-text",
            port,
            { whatsapp_group_id: GROUP, message: "Hi" },
            TOKEN
          ),
          await post(
            "/internal/send-text-dm",
            port,
            { recipient_phone: "237693663641", message: "Hi" },
            TOKEN
          ),
          await post(
            "/internal/send-document",
            port,
            { whatsapp_group_id: GROUP, filename: "r.pdf", pdf_base64: PDF },
            TOKEN
          ),
          await post(
            "/internal/send-document-dm",
            port,
            { recipient_phone: "237693663641", filename: "r.pdf", pdf_base64: PDF },
            TOKEN
          ),
          await post(
            "/internal/issue-reminders/send",
            port,
            {
              issueId: 42,
              type: "created",
              recipientPhone: "+237690123456",
              title: "Faire l inventaire",
              priority: "high",
              dueDate: "2026-09-26T18:00:00+01:00",
              assignedBy: "Eric",
              idempotencyKey: "issue:42:created:sanitize",
            },
            TOKEN
          ),
        ];

        for (const res of responses) {
          expect(res.status).toBe(502);
          expect(res.body.error).toBe("send_failed");
          expect(typeof res.body.message).toBe("string");
          expect(res.body.message.length).toBeGreaterThan(0);
          expect(JSON.stringify(res.body)).not.toContain("secret-detail");
          expect(JSON.stringify(res.body)).not.toContain("237690000000");
        }
      });

      it("tells the backend a number is not on WhatsApp without echoing the number", async () => {
        const err = new Error(
          "Phone number is not registered on WhatsApp: 237693663641@c.us"
        );
        err.code = "not_on_whatsapp";
        const sendTextDm = jest.fn().mockRejectedValue(err);
        const port = await start({ sendTextDm });
        jest.spyOn(console, "log").mockImplementation(() => {});

        const res = await post(
          "/internal/send-text-dm",
          port,
          { recipient_phone: "237693663641", message: "Hi" },
          TOKEN
        );

        expect(res.status).toBe(502);
        expect(res.body.error).toBe("send_failed");
        expect(res.body.message).toBe(
          "Phone number is not registered on WhatsApp"
        );
      });
    });
  });
});
